import { RevalidationWorker } from "./outbox/revalidation.worker";
import { ContactRetentionWorker } from "./privacy/contact-retention.worker";
import { LinkCheckWorker } from "./link-check/link-check.worker";
import { PublicationWorker } from "./publication/publication.worker";
import { Module } from "@nestjs/common";
import { PrismaService } from "./database/prisma.service";
import { MediaPurgeWorker } from "./media/media-purge.worker";
import { PreviewCleanupWorker } from "./preview/preview-cleanup.worker";

@Module({ providers: [PrismaService, MediaPurgeWorker, PreviewCleanupWorker, PublicationWorker, LinkCheckWorker, ContactRetentionWorker, RevalidationWorker] })
export class WorkerModule {}
