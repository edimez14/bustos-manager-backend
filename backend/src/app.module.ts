// código nuevo edizon
import { AnalyticsController } from "./analytics/analytics.controller";
import { AnalyticsService } from "./analytics/analytics.service";
import { OperationsController } from "./operations/operations.controller";
import { ContactRetentionController } from "./privacy/contact-retention.controller";
import { ContactExportsController } from "./exports/contact-exports.controller";
import { ContactsController } from "./contacts/contacts.controller";
import { SubmissionsController } from "./submissions/submissions.controller";
import { LinkCheckController } from "./link-check/link-check.controller";
import { CrawlController } from "./seo/crawl.controller";
import { PublicRedirectController, RedirectsController } from "./redirects/redirects.controller";
import { DraftRouteController } from "./routes/draft-route.controller";
import { SeoEditorController } from "./seo/seo-editor.controller";
import { SchedulingController } from "./publication/scheduling.controller";
import { PublishedArticlesController } from "./public/published-articles.controller";
import { PublicTaxonomyController, TaxonomyController } from "./taxonomy/taxonomy.controller";
import { PostsController } from "./posts/posts.controller";
import { ContentArchiveController } from "./content/content-archive.controller";
import { PublicSettingsController, SiteNavigationController } from "./settings/site-navigation.controller";
import { SiteNavigationService } from "./settings/site-navigation.service";
import { RevisionRestoreController } from "./revisions/revision-restore.controller";
import { RevisionRestoreService } from "./revisions/revision-restore.service";
import { RevisionHistoryController } from "./revisions/revision-history.controller";
import { PublicationController } from "./publication/publication.controller";
import { PublicationService } from "./publication/publication.service";
import { PublishedDocumentController } from "./public/published-document";
import { PreviewController } from "./preview/preview.controller";
import { PreviewService } from "./preview/preview.service";
import { AuditController } from "./audit/audit.controller";
import { AuditService } from "./audit/audit.service";
import { DashboardController } from "./dashboard/dashboard.controller";
import { CatalogController } from "./content/catalog.controller";
import { CatalogService } from "./content/catalog.service";
import { DraftEditorController } from "./content/draft-editor.controller";
import { EditorialPresetsController } from "./content/editorial-presets.controller";
import { EditorialPresetsService } from "./content/editorial-presets.service";
import { DraftEditorService } from "./content/draft-editor.service";
import { MediaController } from "./media/media.controller";
import { MediaArchiveController } from "./media/media-archive.controller";
import { MediaArchiveService } from "./media/media-archive.service";
import { MediaAltController } from "./media/media-alt.controller";
import { MediaService } from "./media/media.service";
import { MediaDeliveryController } from "./media/media-delivery.controller";
import { MediaDeliveryService } from "./media/media-delivery.service";
import { APP_GUARD } from "@nestjs/core";
import { PermissionGuard } from "./access/permission.guard";
import { Module } from "@nestjs/common";
import { UsersController } from "./users/users.controller";
import { UsersService } from "./users/users.service";
import { AuthController } from "./auth/auth.controller";
import { AuthService } from "./auth/auth.service";
import { PasswordResetController } from "./auth/password-reset.controller";
import { PasswordResetService } from "./auth/password-reset.service";
import { PrismaService } from "./database/prisma.service";
import { HealthController } from "./health/health.controller";

@Module({
  // código nuevo edizon
  controllers: [AnalyticsController, OperationsController, HealthController, AuthController, PasswordResetController, UsersController, AuditController, DashboardController, CatalogController, PostsController, TaxonomyController, PublicTaxonomyController, ContentArchiveController, DraftEditorController, EditorialPresetsController, PreviewController, PublicationController, SchedulingController, DraftRouteController, RedirectsController, PublicRedirectController, CrawlController, SeoEditorController, LinkCheckController, RevisionHistoryController, RevisionRestoreController, SiteNavigationController, PublicSettingsController, PublishedDocumentController, PublishedArticlesController, SubmissionsController, ContactsController, ContactExportsController, ContactRetentionController, MediaController, MediaArchiveController, MediaAltController, MediaDeliveryController],
  providers: [AnalyticsService, PrismaService, AuthService, PasswordResetService, UsersService, AuditService, CatalogService, DraftEditorService, EditorialPresetsService, PreviewService, PublicationService, RevisionRestoreService, SiteNavigationService, MediaService, MediaArchiveService, MediaDeliveryService, { provide: APP_GUARD, useClass: PermissionGuard }],
})
export class AppModule {}
