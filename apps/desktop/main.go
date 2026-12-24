package main

import (
	"context"
	"embed"
	"log"
	"log/slog"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	wailsevents "github.com/wailsapp/wails/v3/pkg/events"
	wailsupdater "github.com/wailsapp/wails/v3/pkg/updater"
	"github.com/wailsapp/wails/v3/pkg/updater/providers/github"

	"github.com/luozhouyang/openscout/apps/desktop/internal/app"
	"github.com/luozhouyang/openscout/apps/desktop/internal/autostart"
	"github.com/luozhouyang/openscout/apps/desktop/internal/integrations"
	"github.com/luozhouyang/openscout/apps/desktop/internal/integrations/amazonsp"
	"github.com/luozhouyang/openscout/apps/desktop/internal/integrations/anyapi"
	intcache "github.com/luozhouyang/openscout/apps/desktop/internal/integrations/cache"
	intcachesqlite "github.com/luozhouyang/openscout/apps/desktop/internal/integrations/cache/sqlite"
	intcatalog "github.com/luozhouyang/openscout/apps/desktop/internal/integrations/catalog"
	intconnections "github.com/luozhouyang/openscout/apps/desktop/internal/integrations/connections"
	intcredentials "github.com/luozhouyang/openscout/apps/desktop/internal/integrations/credentials"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/connect"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/gateway"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/integration"
	"github.com/luozhouyang/openscout/apps/desktop/internal/ops/store"
	"github.com/luozhouyang/openscout/apps/desktop/internal/paths"
	"github.com/luozhouyang/openscout/apps/desktop/internal/secrets"
	"github.com/luozhouyang/openscout/apps/desktop/internal/system"
	"github.com/luozhouyang/openscout/apps/desktop/internal/taskengine"
	"github.com/luozhouyang/openscout/apps/desktop/services"
)

//go:embed all:frontend/dist
var assets embed.FS

//go:embed resources/tray/trayTemplate.png
var trayTemplateIcon []byte

//go:embed resources/tray/tray-light.png
var trayLightIcon []byte

var version = "0.3.0"

func main() {
	if err := run(); err != nil {
		log.Fatal(err)
	}
}

func run() error {
	appPaths, err := resolvePaths()
	if err != nil {
		return err
	}

	desktopApp, err := app.New(app.Config{Version: version, Paths: appPaths, EnableRuntime: true, ChannelPort: 47831})
	if err != nil {
		return err
	}
	registerTypedEvents()

	disabledReason := system.DisabledReasonEnv
	if version == "" || version == "dev" || strings.HasSuffix(version, "-dev") {
		disabledReason = system.DisabledReasonDevelopment
	}
	systemService := services.NewSystemServiceWithOptions(services.SystemServiceOptions{
		Version:   version,
		Platform:  runtime.GOOS,
		Paths:     appPaths,
		Autostart: autostart.NewDefault(),
		Updater:   system.NewDisabledUpdater(version, disabledReason),
	})

	if home, err := os.UserHomeDir(); err == nil {
		autostart.CleanupLegacy(home, os.Getenv("XDG_CONFIG_HOME"), slog.Default())
	}

	var isQuitting atomic.Bool
	closeBehavior := app.CloseBehavior{CloseToTray: true}
	var mainWindow application.Window
	showMainWindow := func() {
		if mainWindow != nil {
			mainWindow.Show()
			mainWindow.Focus()
		}
	}
	desktopApp.SetDesktopFocusHandler(showMainWindow)
	shutdown := func() {
		isQuitting.Store(true)
		if err := desktopApp.ShutdownWithTimeout(context.Background(), app.DefaultShutdownTimeout); err != nil {
			log.Printf("shutdown error: %v", err)
		}
	}

	extensionService := services.NewExtensionService(desktopApp.Channel())
	databaseService := services.NewDatabaseService(desktopApp.DB(), appPaths)
	secureStore := secrets.NewStore(
		filepath.Join(appPaths.UserData, "secrets.json"),
		secrets.NewKeyringProvider(secrets.SystemKeyring{}),
	)
	aiProviderService := services.NewAIProviderServiceWithOptions(services.AIProviderServiceOptions{
		MetadataPath: filepath.Join(appPaths.UserData, "ai-providers.json"),
		Secrets:      secureStore,
		Now:          time.Now,
	})
	reviewAnalysisCoordinator := services.NewReviewAnalysisCoordinator(desktopApp.DB(), services.ReviewAnalysisCoordinatorOptions{
		Enqueuer: desktopApp.TaskEngine(),
		AI:       aiProviderService,
		Sink:     desktopApp,
		Now:      time.Now,
	})
	productsService := services.NewProductsServiceWithOptions(desktopApp.DB(), services.ProductsServiceOptions{
		Analysis: reviewAnalysisCoordinator,
	})
	comparisonService := services.NewComparisonService(desktopApp.DB())
	productIntelligenceService := services.NewProductIntelligenceService(desktopApp.DB())
	platformsService := services.NewPlatformsService(desktopApp.DB())
	profitService := services.NewProfitService(desktopApp.DB())
	sourcingService := services.NewSourcingService(desktopApp.DB())
	taskService := services.NewTaskService(desktopApp.DB(), desktopApp.TaskEngine())
	taskCommandService := services.NewTaskCommandService(desktopApp.TaskEngine())
	settingsService := services.NewSettingsServiceWithOptions(services.SettingsServiceOptions{
		DB:          desktopApp.DB(),
		UserDataDir: appPaths.UserData,
	})
	dashboardService := services.NewDashboardServiceWithOptions(desktopApp.DB(), services.DashboardServiceOptions{
		CollectionConnected: func() bool {
			return desktopApp.Channel() == nil || desktopApp.Channel().Status().Connected
		},
	})
	marketService := services.NewMarketService(desktopApp.DB())
	opportunitiesService := services.NewOpportunitiesService(desktopApp.DB())
	keywordsService := services.NewKeywordsService(desktopApp.DB())
	socialService := services.NewSocialServiceWithOptions(services.SocialServiceOptions{
		DB:        desktopApp.DB(),
		Transport: services.NewChannelSocialTransport(desktopApp.Channel()),
	})
	trendsService := services.NewTrendsService(desktopApp.DB())
	discoveryService := services.NewDiscoveryService(desktopApp.DB())
	listingsService := services.NewListingsServiceWithOptions(desktopApp.DB(), services.ListingsServiceOptions{
		Analysis: reviewAnalysisCoordinator,
	})
	sellersService := services.NewSellersService(desktopApp.DB())
	evidenceService := services.NewEvidenceService(desktopApp.DB())
	trackingService := services.NewTrackingServiceWithOptions(services.TrackingServiceOptions{
		DB:        desktopApp.DB(),
		Enqueuer:  desktopApp.TaskEngine(),
		Refresher: services.NewCollectionTrackingRefresher(desktopApp.Collector()),
		Connected: func() bool {
			return desktopApp.Channel() == nil || desktopApp.Channel().Status().Connected
		},
	})
	marketWatchService := services.NewMarketWatchService(desktopApp.DB())
	if scheduler := desktopApp.Scheduler(); scheduler != nil {
		scheduler.SetExtraTick(marketWatchService.Tick)
	}
	opsTokenStore := secureStore
	opsRegistry := integration.NewRegistry(
		integration.NewEtsyAdapter(nil, "https://openapi.etsy.com"),
		integration.NewAmazonAdapter(nil),
	)
	connectManager := connect.NewManager(connect.Config{
		Registry:    opsRegistry,
		Secrets:     opsTokenStore,
		Connections: store.New(desktopApp.DB()),
		APIKeys:     map[string]string{"etsy": os.Getenv("ETSY_API_KEY")},
		Platforms:   []string{"etsy", "amazon"},
		RedirectURI: getenv("OPS_OAUTH_REDIRECT_URI", "http://127.0.0.1:47832/oauth/callback"),
		ListenAddr:  getenv("OPS_OAUTH_LISTEN_ADDR", "127.0.0.1:47832"),
		FlowTTL:     10 * time.Minute,
	})
	defer connectManager.Close()
	gatewayExecutor := gateway.NewExecutor(gateway.ExecutorOptions{
		Timeout:       30 * time.Second,
		MaxConcurrent: 4,
		MinInterval:   100 * time.Millisecond,
		MaxAttempts:   3,
		BaseBackoff:   250 * time.Millisecond,
	})
	opsChannelOptions := services.OpsChannelOptions{
		DB:       desktopApp.DB(),
		Manager:  connectManager,
		Executor: gatewayExecutor,
	}
	opsStoresService := services.NewOpsStoresServiceWithOptions(services.OpsStoresServiceOptions{
		DB:      desktopApp.DB(),
		Manager: connectManager,
	})
	opsProductsService := services.NewOpsProductsServiceWithOptions(services.OpsProductsServiceOptions{
		OpsChannelOptions: opsChannelOptions,
	})
	opsOrdersService := services.NewOpsOrdersServiceWithOptions(services.OpsOrdersServiceOptions{
		OpsChannelOptions: opsChannelOptions,
	})
	opsSuppliersService := services.NewOpsSuppliersService(desktopApp.DB())
	opsLogisticsService := services.NewOpsLogisticsServiceWithOptions(services.OpsLogisticsServiceOptions{
		OpsChannelOptions: opsChannelOptions,
	})
	opsAdsService := services.NewOpsAdsServiceWithOptions(services.OpsAdsServiceOptions{
		OpsChannelOptions: opsChannelOptions,
	})
	integrationCatalog, err := intcatalog.NewBuiltin()
	if err != nil {
		return err
	}
	credentialService := intcredentials.NewService(secureStore)
	connectionRepo := intconnections.NewRepository(desktopApp.DB())
	cacheStore := intcachesqlite.NewStore(desktopApp.DB())
	cacheService := intcache.NewService(cacheStore, intcache.ServiceOptions{
		Now:      time.Now,
		MaxBytes: 256 << 20,
	})
	anyAPIProvider, _ := integrationCatalog.Provider(anyapi.ProviderID)
	anyAPIAdapter := anyapi.NewAdapter(nil, anyAPIProvider.DefaultBaseURL)
	amazonSPAdapter := amazonsp.NewAdapter(nil)
	integrationRegistry := integrations.NewRegistry(anyAPIAdapter, amazonSPAdapter)
	connectionService := integrations.NewConnectionService(integrations.ConnectionServiceOptions{
		Repo:         connectionRepo,
		Credentials:  credentialService,
		Catalog:      integrationCatalog,
		Adapters:     integrationRegistry,
		CacheCleaner: cacheService,
		Now:          time.Now,
	})
	integrationsService, err := services.NewIntegrationsServiceWithOptions(services.IntegrationsServiceOptions{
		Catalog:     integrationCatalog,
		Connections: connectionService,
		Cache:       cacheService,
	})
	if err != nil {
		return err
	}
	if _, err := cacheService.PurgeExpired(context.Background()); err != nil {
		log.Printf("integration cache purge warning: %v", err)
	}
	if _, err := cacheService.EvictToCapacity(context.Background()); err != nil {
		log.Printf("integration cache eviction warning: %v", err)
	}
	maintenanceCtx, stopMaintenance := context.WithCancel(context.Background())
	defer stopMaintenance()
	go func() {
		ticker := time.NewTicker(time.Hour)
		defer ticker.Stop()
		for {
			select {
			case <-maintenanceCtx.Done():
				return
			case <-ticker.C:
				if _, err := cacheService.PurgeExpired(maintenanceCtx); err != nil {
					log.Printf("integration cache purge warning: %v", err)
				}
				if _, err := cacheService.EvictToCapacity(maintenanceCtx); err != nil {
					log.Printf("integration cache eviction warning: %v", err)
				}
			}
		}
	}()
	if engine := desktopApp.TaskEngine(); engine != nil {
		engine.SetHandlers(taskengine.HandlerFuncs{
			ReviewAnalysis: func(ctx context.Context, args taskengine.ReviewAnalysisJobArgs) error {
				return reviewAnalysisCoordinator.RunListingReviewAnalysis(ctx, args.ListingID)
			},
			TrackingRefresh: trackingService.HandleRefreshTask,
		})
	}

	wailsApp := application.New(application.Options{
		Name:        "OpenScout",
		Description: "Local-first product research workbench",
		Services: []application.Service{
			application.NewService(systemService),
			application.NewService(extensionService),
			application.NewService(databaseService),
			application.NewService(productsService),
			application.NewService(comparisonService),
			application.NewService(productIntelligenceService),
			application.NewService(platformsService),
			application.NewService(profitService),
			application.NewService(sourcingService),
			application.NewService(trackingService),
			application.NewService(marketWatchService),
			application.NewService(taskService),
			application.NewService(taskCommandService),
			application.NewService(settingsService),
			application.NewService(aiProviderService),
			application.NewService(dashboardService),
			application.NewService(marketService),
			application.NewService(opportunitiesService),
			application.NewService(keywordsService),
			application.NewService(socialService),
			application.NewService(trendsService),
			application.NewService(discoveryService),
			application.NewService(listingsService),
			application.NewService(sellersService),
			application.NewService(evidenceService),
			application.NewService(opsStoresService),
			application.NewService(opsProductsService),
			application.NewService(opsOrdersService),
			application.NewService(opsSuppliersService),
			application.NewService(opsLogisticsService),
			application.NewService(opsAdsService),
			application.NewService(integrationsService),
		},
		Assets: application.AssetOptions{
			Handler: application.AssetFileServerFS(assets),
		},
		Mac: application.MacOptions{
			ApplicationShouldTerminateAfterLastWindowClosed: false,
		},
		SingleInstance: &application.SingleInstanceOptions{
			UniqueID: "com.openscout.desktop",
			OnSecondInstanceLaunch: func(data application.SecondInstanceData) {
				showMainWindow()
			},
		},
		OnShutdown: func() {
			shutdown()
		},
	})
	desktopApp.AddSink(app.NewWailsEventSink(wailsApp.Event))
	configureUpdater(wailsApp, systemService)
	if err := desktopApp.Start(context.Background()); err != nil {
		log.Printf("runtime start warning: %v", err)
	}

	mainWindow = wailsApp.Window.NewWithOptions(mainWindowOptions(runtime.GOOS))
	mainWindow.RegisterHook(wailsevents.Common.WindowClosing, func(e *application.WindowEvent) {
		if closeBehavior.ShouldHideOnClose(isQuitting.Load()) {
			mainWindow.Hide()
			e.Cancel()
		}
	})

	tray := buildTray(wailsApp, systemService, showMainWindow, &isQuitting)
	_ = tray

	if err := wailsApp.Run(); err != nil {
		shutdown()
		return err
	}
	shutdown()
	return nil
}

var registerTypedEventsOnce sync.Once

// registerTypedEvents registers all typed Wails events. It lives in package
// main so the internal/app package does not need to import Wails directly.
func registerTypedEvents() {
	registerTypedEventsOnce.Do(func() {
		application.RegisterEvent[app.ResearchTaskUpdated](app.EventResearchTaskUpdated)
		application.RegisterEvent[app.ResearchTaskProgress](app.EventResearchTaskProgress)
		application.RegisterEvent[app.ResearchTaskUpdated](app.EventTaskUpdated)
		application.RegisterEvent[app.ResearchTaskProgress](app.EventTaskProgress)
		application.RegisterEvent[app.ProductReviewAnalysisUpdated](app.EventProductReviewAnalysisUpdated)
		application.RegisterEvent[app.SocialCaptureUpdated](app.EventSocialCaptureUpdated)
		application.RegisterEvent[app.ExtensionPairingRequest](app.EventExtensionPairingRequest)
		application.RegisterEvent[app.ExtensionStatus](app.EventExtensionStatus)
		application.RegisterEvent[app.UpdateStatusChangedEvent](app.EventUpdateStatusChanged)
	})
}

func getenv(key, fallback string) string {
	if value := strings.TrimSpace(os.Getenv(key)); value != "" {
		return value
	}
	return fallback
}

func resolvePaths() (paths.Paths, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return paths.Paths{}, err
	}
	env := map[string]string{
		"XDG_DATA_HOME": os.Getenv("XDG_DATA_HOME"),
		"APPDATA":       os.Getenv("APPDATA"),
	}
	return paths.Resolve(runtime.GOOS, env, home), nil
}

func configureUpdater(wailsApp *application.App, systemService *services.SystemService) {
	repo := strings.TrimSpace(os.Getenv(system.DefaultReleaseRepositoryEnvName))
	if repo == "" || version == "" || version == "dev" || strings.HasSuffix(version, "-dev") {
		return
	}
	provider, err := github.New(github.Config{
		Repository:    repo,
		ChecksumAsset: "SHA256SUMS",
	})
	if err != nil {
		log.Printf("updater disabled: %v", err)
		return
	}
	if err := wailsApp.Updater.Init(wailsupdater.Config{
		CurrentVersion: version,
		Providers:      []wailsupdater.Provider{provider},
	}); err != nil {
		log.Printf("updater disabled: %v", err)
		return
	}
	services.ConfigureUpdater(systemService, system.NewWailsUpdater(wailsApp.Updater, system.WailsUpdaterOptions{
		Version:           version,
		ReleaseRepository: repo,
		OpenURL:           wailsApp.Browser.OpenURL,
	}))
}

func buildTray(
	wailsApp *application.App,
	systemService *services.SystemService,
	showMainWindow func(),
	isQuitting *atomic.Bool,
) *application.SystemTray {
	tray := wailsApp.SystemTray.New()
	if runtime.GOOS == "darwin" {
		tray.SetTemplateIcon(trayTemplateIcon)
	} else {
		tray.SetIcon(trayLightIcon)
	}
	tray.SetTooltip("OpenScout")
	tray.OnClick(showMainWindow)

	autostartStatus, _ := systemService.GetAutostart()
	items := app.TrayMenuItems(app.TrayState{
		Visible:       true,
		Autostart:     autostartStatus.Enabled,
		AutostartOK:   autostartStatus.Supported,
		UpdateEnabled: true,
	})
	menu := wailsApp.NewMenu()
	for _, item := range items {
		switch item.Kind {
		case app.MenuItemSeparator:
			menu.AddSeparator()
		case app.MenuItemCheckbox:
			entry := menu.AddCheckbox(item.Label, item.Checked).SetEnabled(!item.Disabled)
			if item.ID == app.MenuAutostart {
				entry.OnClick(func(ctx *application.Context) {
					clicked := ctx.ClickedMenuItem()
					enabled := clicked.Checked()
					status, err := systemService.SetAutostart(services.AutoStartInput{Enabled: enabled})
					if err != nil {
						log.Printf("autostart update failed: %v", err)
						clicked.SetChecked(!enabled)
						return
					}
					if !status.Supported {
						clicked.SetChecked(false)
					}
				})
			}
		default:
			entry := menu.Add(item.Label).SetEnabled(!item.Disabled)
			switch item.ID {
			case app.MenuShow:
				entry.OnClick(func(*application.Context) {
					showMainWindow()
				})
			case app.MenuCheckUpdate:
				entry.OnClick(func(*application.Context) {
					go func() {
						ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
						defer cancel()
						status, err := systemService.CheckUpdate(ctx)
						if err != nil {
							log.Printf("update check failed: %v", err)
							return
						}
						wailsApp.Event.Emit(app.EventUpdateStatusChanged, status)
					}()
				})
			case app.MenuQuit:
				entry.OnClick(func(*application.Context) {
					isQuitting.Store(true)
					wailsApp.Quit()
				})
			}
		}
	}
	tray.SetMenu(menu)
	return tray
}
