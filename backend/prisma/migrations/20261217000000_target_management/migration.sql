-- Sales & marketing target management (additive only: new tables, no changes to existing ones)
CREATE TABLE `target_categories` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `key` VARCHAR(60) NULL,
    `name` VARCHAR(120) NOT NULL,
    `description` TEXT NULL,
    `color` VARCHAR(9) NULL,
    `position` INTEGER NOT NULL DEFAULT 0,
    `isSystem` BOOLEAN NOT NULL DEFAULT false,
    `active` BOOLEAN NOT NULL DEFAULT true,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `target_categories_key_key`(`key`),
    UNIQUE INDEX `target_categories_name_key`(`name`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `target_kpis` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `key` VARCHAR(60) NOT NULL,
    `categoryId` INTEGER NOT NULL,
    `name` VARCHAR(160) NOT NULL,
    `description` TEXT NULL,
    `unit` VARCHAR(30) NOT NULL DEFAULT 'count',
    `source` VARCHAR(60) NOT NULL DEFAULT 'manual',
    `aggregation` VARCHAR(10) NOT NULL DEFAULT 'sum',
    `direction` VARCHAR(10) NOT NULL DEFAULT 'higher',
    `position` INTEGER NOT NULL DEFAULT 0,
    `isSystem` BOOLEAN NOT NULL DEFAULT false,
    `active` BOOLEAN NOT NULL DEFAULT true,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `target_kpis_key_key`(`key`),
    INDEX `target_kpis_categoryId_idx`(`categoryId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `target_teams` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `name` VARCHAR(120) NOT NULL,
    `description` TEXT NULL,
    `leaderId` INTEGER NULL,
    `departmentId` INTEGER NULL,
    `active` BOOLEAN NOT NULL DEFAULT true,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `target_teams_name_key`(`name`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `target_team_members` (
    `teamId` INTEGER NOT NULL,
    `userId` INTEGER NOT NULL,

    INDEX `target_team_members_userId_idx`(`userId`),
    PRIMARY KEY (`teamId`, `userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `targets` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `name` VARCHAR(190) NOT NULL,
    `description` TEXT NULL,
    `kpiId` INTEGER NOT NULL,
    `assigneeType` VARCHAR(12) NOT NULL DEFAULT 'user',
    `userId` INTEGER NULL,
    `teamId` INTEGER NULL,
    `departmentId` INTEGER NULL,
    `campaignId` INTEGER NULL,
    `targetValue` DECIMAL(18, 2) NOT NULL,
    `unit` VARCHAR(30) NULL,
    `periodType` VARCHAR(10) NOT NULL DEFAULT 'monthly',
    `recurring` BOOLEAN NOT NULL DEFAULT false,
    `startDate` DATE NOT NULL,
    `endDate` DATE NULL,
    `priority` VARCHAR(10) NOT NULL DEFAULT 'Medium',
    `calcMethod` VARCHAR(10) NOT NULL DEFAULT 'auto',
    `status` VARCHAR(12) NOT NULL DEFAULT 'Active',
    `parentId` INTEGER NULL,
    `familyId` INTEGER NULL,
    `isOverride` BOOLEAN NOT NULL DEFAULT false,
    `createdById` INTEGER NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `targets_status_periodType_startDate_idx`(`status`, `periodType`, `startDate`),
    INDEX `targets_userId_idx`(`userId`),
    INDEX `targets_teamId_idx`(`teamId`),
    INDEX `targets_departmentId_idx`(`departmentId`),
    INDEX `targets_familyId_idx`(`familyId`),
    INDEX `targets_parentId_idx`(`parentId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `target_entries` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `targetId` INTEGER NOT NULL,
    `familyId` INTEGER NOT NULL,
    `userId` INTEGER NOT NULL,
    `entryDate` DATE NOT NULL,
    `value` DECIMAL(18, 2) NOT NULL,
    `reference` VARCHAR(120) NULL,
    `note` TEXT NULL,
    `evidenceUrl` VARCHAR(500) NULL,
    `status` VARCHAR(10) NOT NULL DEFAULT 'Pending',
    `recordedById` INTEGER NOT NULL,
    `reviewedById` INTEGER NULL,
    `reviewedAt` DATETIME(3) NULL,
    `reviewNote` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `target_entries_familyId_reference_key`(`familyId`, `reference`),
    INDEX `target_entries_familyId_status_entryDate_idx`(`familyId`, `status`, `entryDate`),
    INDEX `target_entries_status_createdAt_idx`(`status`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `target_kpis` ADD CONSTRAINT `target_kpis_categoryId_fkey` FOREIGN KEY (`categoryId`) REFERENCES `target_categories`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `target_team_members` ADD CONSTRAINT `target_team_members_teamId_fkey` FOREIGN KEY (`teamId`) REFERENCES `target_teams`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `targets` ADD CONSTRAINT `targets_kpiId_fkey` FOREIGN KEY (`kpiId`) REFERENCES `target_kpis`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `targets` ADD CONSTRAINT `targets_teamId_fkey` FOREIGN KEY (`teamId`) REFERENCES `target_teams`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `targets` ADD CONSTRAINT `targets_parentId_fkey` FOREIGN KEY (`parentId`) REFERENCES `targets`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `target_entries` ADD CONSTRAINT `target_entries_targetId_fkey` FOREIGN KEY (`targetId`) REFERENCES `targets`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
