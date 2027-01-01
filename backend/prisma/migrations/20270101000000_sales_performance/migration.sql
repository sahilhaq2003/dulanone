-- Sales performance upgrade. Additive only: no column, table or record is removed or overwritten.
-- Former approval information (approvedBy, approvedAt, remarks, review notes) stays on the research and lead records.

-- AlterTable
ALTER TABLE `leads` ADD COLUMN `assignedById` INTEGER NULL,
    ADD COLUMN `legacy` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `legacyContact` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `lostCategory` VARCHAR(60) NULL,
    ADD COLUMN `lostDetails` JSON NULL,
    ADD COLUMN `stageEnteredAt` DATETIME(3) NULL;

-- AlterTable
ALTER TABLE `sales_calls` ADD COLUMN `contactNumber` VARCHAR(40) NULL,
    ADD COLUMN `durationSeconds` INTEGER NULL,
    ADD COLUMN `meetingStatus` VARCHAR(40) NULL,
    ADD COLUMN `nextAction` VARCHAR(500) NULL,
    ADD COLUMN `noMeetingReason` TEXT NULL,
    ADD COLUMN `packageStatus` VARCHAR(40) NULL,
    ADD COLUMN `purpose` VARCHAR(20) NULL,
    ADD COLUMN `stageKey` VARCHAR(40) NULL,
    ADD COLUMN `validatedAt` DATETIME(3) NULL,
    ADD COLUMN `voidReason` TEXT NULL,
    ADD COLUMN `voidedAt` DATETIME(3) NULL,
    ADD COLUMN `voidedById` INTEGER NULL;

-- AlterTable
ALTER TABLE `lead_research` ADD COLUMN `city` VARCHAR(120) NULL,
    ADD COLUMN `district` VARCHAR(60) NULL,
    ADD COLUMN `domainKey` VARCHAR(190) NULL,
    ADD COLUMN `duplicateById` INTEGER NULL,
    ADD COLUMN `duplicateReason` TEXT NULL,
    ADD COLUMN `emailKey` VARCHAR(190) NULL,
    ADD COLUMN `legacy` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `legacyStatus` VARCHAR(30) NULL,
    ADD COLUMN `linkedLeadId` INTEGER NULL,
    ADD COLUMN `nameKey` VARCHAR(190) NULL,
    ADD COLUMN `opportunityFlags` JSON NULL,
    ADD COLUMN `phoneKey` VARCHAR(12) NULL,
    ADD COLUMN `profileUrls` JSON NULL,
    ADD COLUMN `researchNotes` TEXT NULL,
    ADD COLUMN `sourcePlatform` VARCHAR(40) NULL,
    ADD COLUMN `sourceUrls` JSON NULL,
    ADD COLUMN `urlKeys` TEXT NULL,
    ADD COLUMN `validAt` DATETIME(3) NULL,
    ADD COLUMN `whatsappKey` VARCHAR(12) NULL;

-- CreateTable
CREATE TABLE `lead_qualifications` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `leadId` INTEGER NOT NULL,
    `data` JSON NOT NULL,
    `completedAt` DATETIME(3) NULL,
    `completedById` INTEGER NULL,
    `updatedById` INTEGER NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `lead_qualifications_leadId_key`(`leadId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `lead_contact_events` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `leadId` INTEGER NULL,
    `leadName` VARCHAR(190) NOT NULL,
    `userId` INTEGER NOT NULL,
    `campaignId` INTEGER NULL,
    `industry` VARCHAR(120) NULL,
    `callId` INTEGER NULL,
    `contactedAt` DATETIME(3) NOT NULL,
    `voidedAt` DATETIME(3) NULL,
    `voidedById` INTEGER NULL,
    `voidReason` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `lead_contact_events_leadId_key`(`leadId`),
    INDEX `lead_contact_events_userId_contactedAt_idx`(`userId`, `contactedAt`),
    INDEX `lead_contact_events_contactedAt_idx`(`contactedAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `lead_win_events` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `leadId` INTEGER NULL,
    `leadName` VARCHAR(190) NOT NULL,
    `userId` INTEGER NULL,
    `dealId` INTEGER NULL,
    `clientId` INTEGER NULL,
    `campaignId` INTEGER NULL,
    `industry` VARCHAR(120) NULL,
    `value` DECIMAL(18, 2) NOT NULL DEFAULT 0,
    `criterion` VARCHAR(30) NOT NULL,
    `wonAt` DATETIME(3) NOT NULL,
    `voidedAt` DATETIME(3) NULL,
    `voidedById` INTEGER NULL,
    `voidReason` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `lead_win_events_leadId_key`(`leadId`),
    INDEX `lead_win_events_userId_wonAt_idx`(`userId`, `wonAt`),
    INDEX `lead_win_events_wonAt_idx`(`wonAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `lead_lost_events` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `leadId` INTEGER NULL,
    `leadName` VARCHAR(190) NOT NULL,
    `userId` INTEGER NULL,
    `ownerId` INTEGER NULL,
    `campaignId` INTEGER NULL,
    `industry` VARCHAR(120) NULL,
    `fromStage` VARCHAR(40) NOT NULL,
    `category` VARCHAR(60) NOT NULL,
    `explanation` TEXT NOT NULL,
    `details` JSON NULL,
    `lostAt` DATETIME(3) NOT NULL,
    `reopenedAt` DATETIME(3) NULL,
    `emailedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `lead_lost_events_ownerId_lostAt_idx`(`ownerId`, `lostAt`),
    INDEX `lead_lost_events_lostAt_idx`(`lostAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `lead_stage_history` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `leadId` INTEGER NOT NULL,
    `fromKey` VARCHAR(40) NULL,
    `toKey` VARCHAR(40) NOT NULL,
    `userId` INTEGER NULL,
    `ownerId` INTEGER NULL,
    `source` VARCHAR(30) NOT NULL,
    `reason` TEXT NULL,
    `enteredAt` DATETIME(3) NOT NULL,

    INDEX `lead_stage_history_leadId_enteredAt_idx`(`leadId`, `enteredAt`),
    INDEX `lead_stage_history_toKey_enteredAt_idx`(`toKey`, `enteredAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `lead_assignments` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `leadId` INTEGER NOT NULL,
    `fromUserId` INTEGER NULL,
    `toUserId` INTEGER NULL,
    `byUserId` INTEGER NULL,
    `bulk` BOOLEAN NOT NULL DEFAULT false,
    `reason` TEXT NULL,
    `assignedAt` DATETIME(3) NOT NULL,

    INDEX `lead_assignments_leadId_assignedAt_idx`(`leadId`, `assignedAt`),
    INDEX `lead_assignments_toUserId_assignedAt_idx`(`toUserId`, `assignedAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `lead_follow_ups` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `leadId` INTEGER NOT NULL,
    `userId` INTEGER NULL,
    `dueAt` DATETIME(3) NOT NULL,
    `status` VARCHAR(20) NOT NULL DEFAULT 'pending',
    `callId` INTEGER NULL,
    `closedAt` DATETIME(3) NULL,
    `closedById` INTEGER NULL,
    `note` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `lead_follow_ups_leadId_status_idx`(`leadId`, `status`),
    INDEX `lead_follow_ups_userId_dueAt_idx`(`userId`, `dueAt`),
    INDEX `lead_follow_ups_status_dueAt_idx`(`status`, `dueAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `sales_target_settings` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `type` VARCHAR(20) NOT NULL,
    `userId` INTEGER NULL,
    `roleKey` VARCHAR(60) NULL,
    `departmentId` INTEGER NULL,
    `effectiveFrom` DATE NOT NULL,
    `active` BOOLEAN NOT NULL DEFAULT true,
    `daily` INTEGER NOT NULL,
    `weekly` INTEGER NULL,
    `monthly` INTEGER NULL,
    `workingDays` INTEGER NULL,
    `monthlyWins` INTEGER NULL,
    `followUpPct` INTEGER NOT NULL DEFAULT 100,
    `reason` TEXT NULL,
    `createdById` INTEGER NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `sales_target_settings_type_userId_effectiveFrom_idx`(`type`, `userId`, `effectiveFrom`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `sales_plans` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `userId` INTEGER NOT NULL,
    `periodType` VARCHAR(10) NOT NULL,
    `periodStart` DATE NOT NULL,
    `periodEnd` DATE NOT NULL,
    `workingDays` INTEGER NULL,
    `researchTarget` INTEGER NULL,
    `contactTarget` INTEGER NULL,
    `winTarget` INTEGER NULL,
    `revenueTarget` DECIMAL(18, 2) NULL,
    `followUpTarget` INTEGER NULL,
    `meetingTarget` INTEGER NULL,
    `industries` JSON NULL,
    `campaignIds` JSON NULL,
    `activities` TEXT NULL,
    `carryForward` TEXT NULL,
    `createdById` INTEGER NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `sales_plans_userId_periodType_periodStart_key`(`userId`, `periodType`, `periodStart`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `research_recaps` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `userId` INTEGER NOT NULL,
    `month` VARCHAR(7) NOT NULL,
    `areas` TEXT NULL,
    `observations` TEXT NULL,
    `challenges` TEXT NULL,
    `outstanding` TEXT NULL,
    `opportunities` TEXT NULL,
    `recommendations` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `research_recaps_userId_month_key`(`userId`, `month`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `sales_calls_purpose_validatedAt_idx` ON `sales_calls`(`purpose`, `validatedAt`);

-- CreateIndex
CREATE INDEX `lead_research_researcherId_validAt_idx` ON `lead_research`(`researcherId`, `validAt`);

-- CreateIndex
CREATE INDEX `lead_research_validAt_idx` ON `lead_research`(`validAt`);

-- CreateIndex
CREATE INDEX `lead_research_phoneKey_idx` ON `lead_research`(`phoneKey`);

-- CreateIndex
CREATE INDEX `lead_research_whatsappKey_idx` ON `lead_research`(`whatsappKey`);

-- CreateIndex
CREATE INDEX `lead_research_emailKey_idx` ON `lead_research`(`emailKey`);

-- CreateIndex
CREATE INDEX `lead_research_domainKey_idx` ON `lead_research`(`domainKey`);

-- CreateIndex
CREATE INDEX `lead_research_nameKey_idx` ON `lead_research`(`nameKey`);

-- AddForeignKey
ALTER TABLE `lead_research` ADD CONSTRAINT `lead_research_linkedLeadId_fkey` FOREIGN KEY (`linkedLeadId`) REFERENCES `leads`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `lead_qualifications` ADD CONSTRAINT `lead_qualifications_leadId_fkey` FOREIGN KEY (`leadId`) REFERENCES `leads`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `lead_contact_events` ADD CONSTRAINT `lead_contact_events_leadId_fkey` FOREIGN KEY (`leadId`) REFERENCES `leads`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `lead_win_events` ADD CONSTRAINT `lead_win_events_leadId_fkey` FOREIGN KEY (`leadId`) REFERENCES `leads`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `lead_lost_events` ADD CONSTRAINT `lead_lost_events_leadId_fkey` FOREIGN KEY (`leadId`) REFERENCES `leads`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `lead_stage_history` ADD CONSTRAINT `lead_stage_history_leadId_fkey` FOREIGN KEY (`leadId`) REFERENCES `leads`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `lead_assignments` ADD CONSTRAINT `lead_assignments_leadId_fkey` FOREIGN KEY (`leadId`) REFERENCES `leads`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `lead_follow_ups` ADD CONSTRAINT `lead_follow_ups_leadId_fkey` FOREIGN KEY (`leadId`) REFERENCES `leads`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;


-- ---------------------------------------------------------------- existing data
-- Existing leads are marked as legacy. Leads already contacted before this tracking started never count as a new contact.
UPDATE `leads` l JOIN `pipeline_stages` s ON s.`id` = l.`stageId`
SET l.`legacy` = 1,
    l.`legacyContact` = (s.`key` <> 'new' OR EXISTS (SELECT 1 FROM `sales_calls` c WHERE c.`leadId` = l.`id` AND c.`outcome` IS NOT NULL AND c.`outcome` NOT IN ('No answer', 'No Answer', 'Busy', 'Invalid Number'))),
    -- When the lead entered its stage was not recorded before; the duration is measured from this upgrade.
    l.`stageEnteredAt` = CASE WHEN l.`ownerId` IS NOT NULL AND s.`isWon` = 0 AND s.`isLost` = 0 THEN UTC_TIMESTAMP(3) ELSE NULL END,
    l.`updatedAt` = l.`updatedAt`;

-- Research: the approval states are retired; the original state is kept in legacyStatus.
-- Submitted or approved → Active (usable, no approval). Corrections requested → Draft. Rejected stays historical.
UPDATE `lead_research` SET
    `legacyStatus` = `status`,
    `legacy` = (`status` NOT IN ('Draft', 'Corrections Requested')),
    `phoneKey` = CASE WHEN CHAR_LENGTH(REGEXP_REPLACE(COALESCE(`phone`, ''), '[^0-9]', '')) >= 9 THEN RIGHT(REGEXP_REPLACE(`phone`, '[^0-9]', ''), 9) END,
    `whatsappKey` = CASE WHEN CHAR_LENGTH(REGEXP_REPLACE(COALESCE(`whatsapp`, ''), '[^0-9]', '')) >= 9 THEN RIGHT(REGEXP_REPLACE(`whatsapp`, '[^0-9]', ''), 9) END,
    `emailKey` = NULLIF(LOWER(TRIM(`email`)), ''),
    `updatedAt` = `updatedAt`;
UPDATE `lead_research` SET `status` = 'Active' WHERE `status` IN ('Pending Approval', 'Approved');
UPDATE `lead_research` SET `status` = 'Draft' WHERE `status` = 'Corrections Requested';

-- Approved research that was linked to an existing lead which already had another research record.
UPDATE `lead_research` r
JOIN `audit_logs` a ON a.`entityType` = 'lead_research' AND a.`action` = 'research.approved' AND CAST(a.`entityId` AS UNSIGNED) = r.`id`
JOIN `leads` l ON l.`id` = CAST(JSON_UNQUOTE(JSON_EXTRACT(a.`details`, '$.leadId')) AS UNSIGNED)
SET r.`linkedLeadId` = l.`id`
WHERE COALESCE(l.`researchId`, 0) <> r.`id`;

-- Open scheduled follow-ups start their own history (a lead still in New is waiting for its first contact, not for a follow-up).
INSERT INTO `lead_follow_ups` (`leadId`, `userId`, `dueAt`, `status`, `createdAt`)
SELECT l.`id`, l.`ownerId`, l.`nextFollowUpAt`, 'pending', UTC_TIMESTAMP(3)
FROM `leads` l JOIN `pipeline_stages` s ON s.`id` = l.`stageId`
WHERE l.`nextFollowUpAt` IS NOT NULL AND l.`archived` = 0 AND s.`isWon` = 0 AND s.`isLost` = 0 AND s.`key` <> 'new';

-- Roles that could approve leads (including roles created by an administrator) can now assign and reassign them.
INSERT INTO `role_permissions` (`roleId`, `permission`, `scope`)
SELECT p.`roleId`, n.`permission`, 'all' FROM `role_permissions` p
JOIN (SELECT 'leads.assign' AS `permission` UNION ALL SELECT 'leads.assign_bulk' UNION ALL SELECT 'leads.reassign' UNION ALL SELECT 'leads.reassign_bulk' UNION ALL SELECT 'research.view') n
WHERE p.`permission` = 'leads.approve'
ON DUPLICATE KEY UPDATE `role_permissions`.`scope` = `role_permissions`.`scope`;

-- Row that serialises research submissions (duplicate check and save happen one at a time).
INSERT IGNORE INTO `settings` (`key`, `value`, `updatedAt`) VALUES ('lock.research.submit', '1', UTC_TIMESTAMP(3));
