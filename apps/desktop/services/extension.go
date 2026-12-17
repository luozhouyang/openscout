package services

import (
	"regexp"
	"strconv"
	"strings"

	"github.com/luozhouyang/openscout/apps/desktop/internal/apperr"
	"github.com/luozhouyang/openscout/apps/desktop/internal/channel"
	"github.com/luozhouyang/openscout/apps/desktop/internal/events"
)

const (
	// ExtensionStoreURL matches packages/contracts EXTENSION_STORE_URL.
	ExtensionStoreURL = "https://chromewebstore.google.com/detail/jjkbnihikjamjkgajhhjnjjkhaonaide"
	// RecommendedExtensionVersion matches packages/contracts RECOMMENDED_EXTENSION_VERSION.
	RecommendedExtensionVersion = "0.1.0"
)

const (
	extensionStatusEventName = "extension.statusChanged"
)

// ExtensionStatus mirrors ExtensionStatusSchema in packages/contracts.
type ExtensionStatus struct {
	Installed          bool                    `json:"installed"`
	Connected          bool                    `json:"connected"`
	ExtensionID        string                  `json:"extensionId,omitempty"`
	ExtensionVersion   string                  `json:"extensionVersion,omitempty"`
	LastSeenAt         string                  `json:"lastSeenAt,omitempty"`
	Port               int                     `json:"port,omitempty"`
	Auth               string                  `json:"auth,omitempty"`
	PendingRequest     *channel.PairingRequest `json:"pendingRequest,omitempty"`
	RecommendedVersion string                  `json:"recommendedVersion,omitempty"`
	StoreURL           string                  `json:"storeUrl,omitempty"`
	UpdateRecommended  bool                    `json:"updateRecommended"`
}

// RespondPairingInput mirrors RespondPairingInputSchema in packages/contracts.
type RespondPairingInput struct {
	RequestID string `json:"requestId"`
	Approve   bool   `json:"approve"`
}

// RespondPairingOutput mirrors RespondPairingResultSchema in packages/contracts.
type RespondPairingOutput struct {
	OK bool `json:"ok"`
}

// RevokePairingOutput mirrors RevokePairingResultSchema in packages/contracts.
type RevokePairingOutput struct {
	Revoked bool `json:"revoked"`
}

// OpenStorePageOutput mirrors ExtensionOpenStorePageOutputSchema.
type OpenStorePageOutput struct {
	OK bool `json:"ok"`
}

// StorePageOpener optionally opens the extension store page in the system
// browser. When it is nil, OpenStorePage reports ok and the frontend opens the
// URL itself, matching the existing browser-api behaviour.
type StorePageOpener interface {
	OpenURL(url string) error
}

// StorePageOpenerFunc adapts a function to StorePageOpener.
type StorePageOpenerFunc func(url string) error

// OpenURL implements StorePageOpener.
func (f StorePageOpenerFunc) OpenURL(url string) error { return f(url) }

// ExtensionServiceOptions configures ExtensionService.
type ExtensionServiceOptions struct {
	Server *channel.Server
	Opener StorePageOpener
	Events events.Sink
}

// ExtensionService exposes extension channel methods to the frontend.
type ExtensionService struct {
	server *channel.Server
	opener StorePageOpener
	events events.Sink
}

// NewExtensionService creates an ExtensionService for server. An optional
// opener can be supplied to open the store page through the system browser.
func NewExtensionService(server *channel.Server, opener ...StorePageOpener) *ExtensionService {
	var op StorePageOpener
	if len(opener) > 0 {
		op = opener[0]
	}
	return NewExtensionServiceWithOptions(ExtensionServiceOptions{
		Server: server,
		Opener: op,
	})
}

// NewExtensionServiceWithOptions creates an ExtensionService with injected
// dependencies.
func NewExtensionServiceWithOptions(opts ExtensionServiceOptions) *ExtensionService {
	return &ExtensionService{
		server: opts.Server,
		opener: opts.Opener,
		events: opts.Events,
	}
}

// GetStatus returns the current extension channel and pairing status. It is
// safe to call when no channel server is configured.
func (s *ExtensionService) GetStatus() ExtensionStatus {
	status := ExtensionStatus{
		Auth:               "unpaired",
		RecommendedVersion: RecommendedExtensionVersion,
		StoreURL:           ExtensionStoreURL,
	}
	if s == nil || s.server == nil {
		return status
	}
	raw := s.server.Status()
	status.Installed = raw.Installed
	status.Connected = raw.Connected
	status.ExtensionID = raw.ExtensionID
	status.ExtensionVersion = raw.ExtensionVersion
	status.LastSeenAt = raw.LastSeenAt
	status.Port = raw.Port
	status.PendingRequest = raw.PendingRequest
	if raw.Auth != "" {
		status.Auth = raw.Auth
	}
	status.UpdateRecommended = extensionUpdateRecommended(raw.ExtensionVersion)
	return status
}

// RespondPairing approves or denies a pending pairing request.
func (s *ExtensionService) RespondPairing(input RespondPairingInput) (RespondPairingOutput, error) {
	requestID := strings.TrimSpace(input.RequestID)
	if requestID == "" {
		return RespondPairingOutput{OK: false}, apperr.New(apperr.CodeInvalidInput, "requestId is required")
	}
	if s == nil || s.server == nil {
		return RespondPairingOutput{OK: false}, apperr.New(apperr.CodeInternal, "extension channel is not available")
	}
	pairing := s.server.Pairing()
	if pairing == nil {
		return RespondPairingOutput{OK: false}, apperr.New(apperr.CodeInternal, "extension pairing manager is not available")
	}
	ok, err := pairing.RespondPairing(requestID, input.Approve)
	if err != nil {
		return RespondPairingOutput{OK: false}, apperr.New(apperr.CodeInternal, "respond to pairing request: "+err.Error())
	}
	if ok {
		s.emitStatus()
	}
	return RespondPairingOutput{OK: ok}, nil
}

// RevokePairing revokes the current pairing and clears persisted state.
func (s *ExtensionService) RevokePairing() (RevokePairingOutput, error) {
	if s == nil || s.server == nil {
		return RevokePairingOutput{Revoked: false}, nil
	}
	revoked, err := s.server.RevokePairing()
	if err != nil {
		return RevokePairingOutput{Revoked: false}, apperr.New(apperr.CodeInternal, "revoke extension pairing: "+err.Error())
	}
	s.emitStatus()
	return RevokePairingOutput{Revoked: revoked}, nil
}

// OpenStorePage reports whether the frontend should open the extension store
// page. When an opener is configured it is invoked here as well; otherwise the
// frontend opens ExtensionStoreURL itself.
func (s *ExtensionService) OpenStorePage() (OpenStorePageOutput, error) {
	if s != nil && s.opener != nil {
		if err := s.opener.OpenURL(ExtensionStoreURL); err != nil {
			return OpenStorePageOutput{OK: false}, apperr.New(apperr.CodeInternal, "open extension store page: "+err.Error())
		}
	}
	return OpenStorePageOutput{OK: true}, nil
}

func (s *ExtensionService) emitStatus() {
	if s == nil || s.events == nil {
		return
	}
	s.events.Emit(extensionStatusEventName, s.GetStatus())
}

var extensionSemverPattern = regexp.MustCompile(`^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$`)

type extensionSemver struct {
	major      int
	minor      int
	patch      int
	prerelease []string
}

func extensionParseSemver(value string) (extensionSemver, bool) {
	match := extensionSemverPattern.FindStringSubmatch(strings.TrimSpace(value))
	if match == nil {
		return extensionSemver{}, false
	}
	major, err1 := strconv.Atoi(match[1])
	minor, err2 := strconv.Atoi(match[2])
	patch, err3 := strconv.Atoi(match[3])
	if err1 != nil || err2 != nil || err3 != nil {
		return extensionSemver{}, false
	}
	var prerelease []string
	if match[4] != "" {
		prerelease = strings.Split(match[4], ".")
	}
	return extensionSemver{major: major, minor: minor, patch: patch, prerelease: prerelease}, true
}

func extensionCompareSemver(leftRaw, rightRaw string) (int, bool) {
	left, ok := extensionParseSemver(leftRaw)
	if !ok {
		return 0, false
	}
	right, ok := extensionParseSemver(rightRaw)
	if !ok {
		return 0, false
	}
	for _, pair := range [][2]int{{left.major, right.major}, {left.minor, right.minor}, {left.patch, right.patch}} {
		if pair[0] != pair[1] {
			if pair[0] < pair[1] {
				return -1, true
			}
			return 1, true
		}
	}
	return extensionComparePrerelease(left.prerelease, right.prerelease), true
}

func extensionComparePrerelease(left, right []string) int {
	if len(left) == 0 && len(right) == 0 {
		return 0
	}
	if len(left) == 0 {
		return 1
	}
	if len(right) == 0 {
		return -1
	}
	length := len(left)
	if len(right) > length {
		length = len(right)
	}
	for i := 0; i < length; i++ {
		if i >= len(left) {
			return -1
		}
		if i >= len(right) {
			return 1
		}
		a, b := left[i], right[i]
		if a == b {
			continue
		}
		aNum, errA := strconv.Atoi(a)
		bNum, errB := strconv.Atoi(b)
		aNumeric := errA == nil && isDecimalDigits(a)
		bNumeric := errB == nil && isDecimalDigits(b)
		if aNumeric && bNumeric {
			if aNum < bNum {
				return -1
			}
			return 1
		}
		if aNumeric {
			return -1
		}
		if bNumeric {
			return 1
		}
		if a < b {
			return -1
		}
		return 1
	}
	return 0
}

func isDecimalDigits(value string) bool {
	if value == "" {
		return false
	}
	for i := 0; i < len(value); i++ {
		if value[i] < '0' || value[i] > '9' {
			return false
		}
	}
	return true
}

func extensionUpdateRecommended(version string) bool {
	if strings.TrimSpace(version) == "" {
		return false
	}
	cmp, ok := extensionCompareSemver(version, RecommendedExtensionVersion)
	return ok && cmp < 0
}
