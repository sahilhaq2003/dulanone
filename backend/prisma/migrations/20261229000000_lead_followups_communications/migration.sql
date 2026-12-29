-- Additive only: existing leads, notifications, emails and payment confirmations are kept as they are.

-- Follow-up result (the scheduled date stays in nextFollowUpAt)
ALTER TABLE `leads` ADD COLUMN `followUpStatus` VARCHAR(20) NULL,
    ADD COLUMN `lastFollowUpAt` DATETIME(3) NULL,
    ADD COLUMN `followUpClosedAt` DATETIME(3) NULL,
    ADD COLUMN `followUpClosedById` INTEGER NULL;

-- WhatsApp messages and contact forms confirmed by employees (emails stay in lead_email_activities)
CREATE TABLE `lead_communications` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `leadId` INTEGER NULL,
    `researchId` INTEGER NULL,
    `campaignId` INTEGER NULL,
    `userId` INTEGER NULL,
    `method` VARCHAR(20) NOT NULL,
    `status` VARCHAR(20) NOT NULL DEFAULT 'confirmed',
    `sentAt` DATETIME(3) NOT NULL,
    `notes` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `lead_communications_leadId_method_status_idx`(`leadId`, `method`, `status`),
    INDEX `lead_communications_researchId_method_status_idx`(`researchId`, `method`, `status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `lead_communications` ADD CONSTRAINT `lead_communications_leadId_fkey` FOREIGN KEY (`leadId`) REFERENCES `leads`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `lead_communications` ADD CONSTRAINT `lead_communications_researchId_fkey` FOREIGN KEY (`researchId`) REFERENCES `lead_research`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- Notification centre
ALTER TABLE `notifications` ADD COLUMN `priority` VARCHAR(10) NOT NULL DEFAULT 'normal';
CREATE INDEX `notifications_userId_type_createdAt_idx` ON `notifications`(`userId`, `type`, `createdAt`);
UPDATE `notifications` SET `priority` = 'high' WHERE `type` IN ('lead.followup_overdue', 'payment.outstanding', 'task.overdue', 'trial.milestone_overdue', 'publish.failed');

-- Links an overdue warning to its lead and follow-up, for history and for stopping stale warnings
ALTER TABLE `email_outbox` ADD COLUMN `leadId` INTEGER NULL,
    ADD COLUMN `followUpAt` DATETIME(3) NULL;
CREATE INDEX `email_outbox_leadId_createdAt_idx` ON `email_outbox`(`leadId`, `createdAt`);

-- What finance verified, separately from what the client claimed
ALTER TABLE `payment_submissions` ADD COLUMN `verifiedAmount` DECIMAL(18, 2) NULL,
    ADD COLUMN `method` VARCHAR(40) NULL;
