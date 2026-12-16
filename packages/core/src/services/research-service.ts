import type {
  CollectionTaskEvent,
  ResearchListInput,
  ResearchTask,
  ResearchTaskInput,
  ResearchTaskStep,
} from '@product-scout/contracts';
import type {
  ListingRepository,
  ProductRepository,
  ResearchReportRepository,
  TaskJobEventRepository,
} from '@product-scout/database';
import { AppError } from '@product-scout/shared';
import { isTerminalTaskStatus } from '@product-scout/task-engine';

import type { CollectionRetryOptions, CollectionService } from './collection-service.ts';
import type { ResearchTaskStore } from './research-task-store.ts';

export interface ResearchServiceOptions {
  tasks: ResearchTaskStore;
  research: ResearchReportRepository;
  collection: CollectionService;
  /** Listing/product reads used to resolve a review capture target. */
  listings?: Pick<ListingRepository, 'findById'> | undefined;
  products?: Pick<ProductRepository, 'findById'> | undefined;
  /** Persisted collection task timeline; omitted in focused tests. */
  taskEvents?: Pick<TaskJobEventRepository, 'listByTask'> | undefined;
}

export interface ResearchDeleteResult {
  /** `false` when the task was already gone. */
  deleted: boolean;
  /** Report files owned by the task, captured before the rows were removed. */
  reportFilePaths: string[];
}

export interface ResearchDeleteOptions {
  /**
   * Removes the task's report files after the task is cancelled and its paths
   * are captured, but before the rows are deleted. A rejection aborts the
   * delete and leaves the task intact so the caller can retry; deleting the
   * rows first would orphan a file whose unlink failed.
   */
  removeReportFiles?: (filePaths: readonly string[]) => Promise<void>;
}

/**
 * Facade used by the `research.*` IPC handlers.
 *
 * Task creation/step planning and the collection lifecycle stay in
 * `CollectionService`; this service adds the listing/query view and keeps the
 * IPC layer free of persistence details.
 */
export class ResearchService {
  private readonly tasks: ResearchTaskStore;
  private readonly reports: ResearchReportRepository;
  private readonly collection: CollectionService;
  private readonly listings: Pick<ListingRepository, 'findById'> | undefined;
  private readonly products: Pick<ProductRepository, 'findById'> | undefined;
  private readonly taskEvents: Pick<TaskJobEventRepository, 'listByTask'> | undefined;

  constructor(options: ResearchServiceOptions) {
    this.tasks = options.tasks;
    this.reports = options.research;
    this.collection = options.collection;
    this.listings = options.listings;
    this.products = options.products;
    this.taskEvents = options.taskEvents;
  }

  create(input: ResearchTaskInput): Promise<ResearchTask> {
    return this.collection.createTask(input);
  }

  start(taskId: string): Promise<ResearchTask> {
    return this.collection.start(taskId);
  }

  pause(taskId: string): Promise<ResearchTask> {
    return this.collection.pause(taskId);
  }

  resume(taskId: string): Promise<ResearchTask> {
    return this.collection.resume(taskId);
  }

  cancel(taskId: string): Promise<ResearchTask> {
    return this.collection.cancel(taskId);
  }

  retry(taskId: string, options?: CollectionRetryOptions): Promise<ResearchTask> {
    return options === undefined
      ? this.collection.retry(taskId)
      : this.collection.retry(taskId, options);
  }

  /**
   * Starts a reviews collection task for one listing the product owns.
   *
   * The URL is built from the platform's known review path; an unknown
   * platform is refused instead of guessing. The task is started immediately
   * and remains visible in the collection workspace like every other task.
   */
  async collectReviews(input: { productId: string; listingId: string }): Promise<ResearchTask> {
    if (this.listings === undefined || this.products === undefined) {
      throw new AppError('NOT_IMPLEMENTED', 'Review collection is not wired');
    }

    const listing = this.listings.findById(input.listingId);
    if (listing === undefined || listing.productId !== input.productId) {
      throw new AppError(
        'INVALID_INPUT',
        `LISTING_NOT_FOUND: listing ${input.listingId} does not belong to product ${input.productId}`,
        { context: { productId: input.productId, listingId: input.listingId } },
      );
    }
    if (this.products.findById(input.productId) === undefined) {
      throw new AppError(
        'INVALID_INPUT',
        `PRODUCT_NOT_FOUND: product ${input.productId} does not exist`,
        { context: { productId: input.productId } },
      );
    }

    // The platform adapter owns how reviews are reached (inline on the
    // listing, a dedicated review document, or an SPA route). The desktop
    // starts from the listing's own URL and the extension adapter resolves any
    // review-specific navigation itself.
    const url = listing.url.trim();
    if (url.length === 0) {
      throw new AppError(
        'INVALID_INPUT',
        `LISTING_URL_MISSING: listing ${listing.id} has no URL to collect reviews from`,
        { context: { productId: input.productId, listingId: input.listingId } },
      );
    }

    const task = await this.collection.createTask({
      goal: `Reviews: ${listing.title}`,
      platforms: [listing.platformId],
      mode: 'reviews',
      url,
    });
    return this.collection.start(task.id);
  }

  /** Rebuilds one failed/completed step without touching its siblings. */
  rerunStep(taskId: string, stepId: string): ResearchTaskStep {
    return this.collection.rerunStep(taskId, stepId);
  }

  get(taskId: string): ResearchTask | undefined {
    return this.tasks.getTask(taskId);
  }

  /**
   * Renames a task. Returns `undefined` when the task does not exist so the IPC
   * layer can map the miss to `INVALID_INPUT`.
   */
  update(taskId: string, name: string): ResearchTask | undefined {
    const trimmed = name.trim();
    if (trimmed.length === 0 || this.tasks.getTask(taskId) === undefined) {
      return undefined;
    }
    this.tasks.updateTask(taskId, { name: trimmed });
    return this.tasks.getTask(taskId);
  }

  /**
   * Deletes a task and cascades its steps and report records atomically.
   *
   * A non-terminal task is cancelled first so an in-flight collection cannot
   * continue writing rows after the delete. Report file paths are captured
   * before the rows disappear and handed to `removeReportFiles` (when given)
   * while the rows are still present: if file removal rejects, the rows are
   * kept so the delete can be retried instead of orphaning the files. Returns
   * `{ deleted: false }` when the task was already gone.
   */
  async delete(taskId: string, options: ResearchDeleteOptions = {}): Promise<ResearchDeleteResult> {
    const task = this.tasks.getTask(taskId);
    if (task === undefined) {
      return { deleted: false, reportFilePaths: [] };
    }

    if (!isTerminalTaskStatus(task.status)) {
      await this.collection.cancel(taskId);
    }

    const reportFilePaths = this.reports.listReports(taskId).map((report) => report.filePath);
    const removeReportFiles = options.removeReportFiles;
    if (removeReportFiles !== undefined) {
      await removeReportFiles(reportFilePaths);
    }
    const deleted = this.tasks.deleteTask(taskId);
    if (deleted) {
      this.reports.deleteReportsForTask(taskId);
    }
    return { deleted, reportFilePaths: deleted ? reportFilePaths : [] };
  }

  status(taskId: string): ResearchTask | undefined {
    return this.collection.status(taskId);
  }

  steps(taskId: string): ResearchTaskStep[] {
    return this.tasks.listSteps(taskId);
  }

  /** Persisted task timeline events, newest surfaced chronologically. */
  listEvents(taskId: string): CollectionTaskEvent[] {
    return this.taskEvents?.listByTask(taskId) ?? [];
  }

  /** Alias matching the renderer-facing task detail field. */
  events(taskId: string): CollectionTaskEvent[] {
    return this.listEvents(taskId);
  }

  list(input: ResearchListInput = {}): ResearchTask[] {
    const limit = input.limit ?? 50;
    const offset = input.offset ?? 0;

    // The repository does not expose a status-filtered query, so fetch the
    // local history and filter *before* paginating. Filtering after slicing
    // produced short/empty pages whenever many tasks shared other statuses.
    const rows = this.tasks.listTasks(100_000);
    let filtered =
      input.status === undefined ? rows : rows.filter((task) => task.status === input.status);
    if (input.collectionOnly === true) {
      // Marketplace collection tasks opt in with a mode at creation time;
      // ordinary research history has no mode and stays out of that panel.
      filtered = filtered.filter((task) => task.input.mode !== undefined);
    }
    return filtered.slice(offset, offset + limit);
  }
}
