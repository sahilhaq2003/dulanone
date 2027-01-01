-- Dulan One 2.0 — GENERATED from backend/prisma/schema.prisma. Do not edit by hand.
-- Dialect: mysql
SET NAMES utf8mb4;
SET FOREIGN_KEY_CHECKS = 0;

CREATE TABLE `roles` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `key` VARCHAR(80) NOT NULL,
  `name` VARCHAR(120) NOT NULL,
  `description` TEXT NULL,
  `isSystem` BOOLEAN NOT NULL DEFAULT false,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `roles_key_key`(`key`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `role_permissions` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `roleId` INTEGER NOT NULL,
  `permission` VARCHAR(120) NOT NULL,
  `scope` VARCHAR(20) NOT NULL DEFAULT 'all',
  PRIMARY KEY (`id`),
  UNIQUE INDEX `role_permissions_roleId_permission_key`(`roleId`, `permission`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `users` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `name` VARCHAR(160) NOT NULL,
  `email` VARCHAR(190) NOT NULL,
  `passwordHash` VARCHAR(255) NOT NULL,
  `passwordAlgo` VARCHAR(20) NOT NULL DEFAULT 'bcrypt',
  `mustResetPassword` BOOLEAN NOT NULL DEFAULT false,
  `kind` ENUM('STAFF', 'CLIENT', 'CONTRACTOR') NOT NULL DEFAULT 'STAFF',
  `roleId` INTEGER NOT NULL,
  `managerId` INTEGER NULL,
  `clientId` INTEGER NULL,
  `active` BOOLEAN NOT NULL DEFAULT true,
  `emailVerifiedAt` DATETIME(3) NULL,
  `mfaSecret` VARCHAR(255) NULL,
  `mfaEnabled` BOOLEAN NOT NULL DEFAULT false,
  `sessionVersion` INTEGER NOT NULL DEFAULT 1,
  `failedLoginCount` INTEGER NOT NULL DEFAULT 0,
  `lockedUntil` DATETIME(3) NULL,
  `lastLoginAt` DATETIME(3) NULL,
  `avatarFileId` INTEGER NULL,
  `timezone` VARCHAR(64) NOT NULL DEFAULT 'Asia/Colombo',
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `users_email_key`(`email`),
  INDEX `users_roleId_idx`(`roleId`),
  INDEX `users_clientId_idx`(`clientId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `refresh_tokens` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `userId` INTEGER NOT NULL,
  `tokenHash` CHAR(64) NOT NULL,
  `familyId` VARCHAR(64) NOT NULL,
  `expiresAt` DATETIME(3) NOT NULL,
  `revokedAt` DATETIME(3) NULL,
  `replacedBy` CHAR(64) NULL,
  `userAgent` VARCHAR(255) NULL,
  `ip` VARCHAR(64) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE INDEX `refresh_tokens_tokenHash_key`(`tokenHash`),
  INDEX `refresh_tokens_userId_idx`(`userId`),
  INDEX `refresh_tokens_familyId_idx`(`familyId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `password_reset_tokens` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `userId` INTEGER NOT NULL,
  `tokenHash` CHAR(64) NOT NULL,
  `purpose` VARCHAR(20) NOT NULL DEFAULT 'reset',
  `expiresAt` DATETIME(3) NOT NULL,
  `usedAt` DATETIME(3) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE INDEX `password_reset_tokens_tokenHash_key`(`tokenHash`),
  INDEX `password_reset_tokens_userId_idx`(`userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `login_attempts` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `attemptKey` CHAR(64) NOT NULL,
  `success` BOOLEAN NOT NULL DEFAULT false,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  INDEX `login_attempts_attemptKey_createdAt_idx`(`attemptKey`, `createdAt`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `user_preferences` (
  `userId` INTEGER NOT NULL,
  `theme` VARCHAR(10) NOT NULL DEFAULT 'system',
  `sidebar` VARCHAR(12) NOT NULL DEFAULT 'expanded',
  `dashboard` JSON NULL,
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `dashboard_widgets` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `userId` INTEGER NOT NULL,
  `widgetKey` VARCHAR(60) NOT NULL,
  `position` INTEGER NOT NULL DEFAULT 0,
  `size` VARCHAR(4) NOT NULL DEFAULT 'md',
  `hidden` BOOLEAN NOT NULL DEFAULT false,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `dashboard_widgets_userId_widgetKey_key`(`userId`, `widgetKey`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `settings` (
  `key` VARCHAR(100) NOT NULL,
  `value` TEXT NOT NULL,
  `isSecret` BOOLEAN NOT NULL DEFAULT false,
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`key`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `audit_logs` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `userId` INTEGER NULL,
  `action` VARCHAR(100) NOT NULL,
  `entityType` VARCHAR(60) NOT NULL,
  `entityId` VARCHAR(60) NULL,
  `details` JSON NULL,
  `ip` VARCHAR(64) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  INDEX `audit_logs_entityType_entityId_idx`(`entityType`, `entityId`),
  INDEX `audit_logs_userId_createdAt_idx`(`userId`, `createdAt`),
  INDEX `audit_logs_createdAt_idx`(`createdAt`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `record_versions` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `entityType` VARCHAR(60) NOT NULL,
  `entityId` INTEGER NOT NULL,
  `version` INTEGER NOT NULL,
  `actorId` INTEGER NULL,
  `snapshot` JSON NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE INDEX `record_versions_entityType_entityId_version_key`(`entityType`, `entityId`, `version`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `legacy_id_map` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `legacyTable` VARCHAR(60) NOT NULL,
  `legacyId` VARCHAR(120) NOT NULL,
  `legacyType` VARCHAR(60) NULL,
  `newTable` VARCHAR(60) NOT NULL,
  `newId` VARCHAR(60) NOT NULL,
  `migratedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE INDEX `legacy_id_map_legacyTable_legacyId_newTable_key`(`legacyTable`, `legacyId`, `newTable`),
  INDEX `legacy_id_map_newTable_newId_idx`(`newTable`, `newId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `number_sequences` (
  `name` VARCHAR(80) NOT NULL,
  `nextValue` INTEGER NOT NULL,
  PRIMARY KEY (`name`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `files` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `entityType` VARCHAR(60) NOT NULL,
  `entityId` INTEGER NULL,
  `folderId` INTEGER NULL,
  `filename` VARCHAR(255) NOT NULL,
  `storageKey` VARCHAR(255) NOT NULL,
  `storage` VARCHAR(20) NOT NULL DEFAULT 'local',
  `mime` VARCHAR(120) NOT NULL,
  `sizeBytes` INTEGER NOT NULL,
  `sha256` CHAR(64) NULL,
  `visibility` VARCHAR(20) NOT NULL DEFAULT 'internal',
  `uploadedById` INTEGER NULL,
  `deletedAt` DATETIME(3) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE INDEX `files_storageKey_key`(`storageKey`),
  INDEX `files_entityType_entityId_idx`(`entityType`, `entityId`),
  INDEX `files_folderId_idx`(`folderId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `folders` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `title` VARCHAR(190) NOT NULL,
  `parentId` INTEGER NULL,
  `scope` VARCHAR(30) NOT NULL DEFAULT 'Company',
  `memberIds` JSON NULL,
  `seedKey` VARCHAR(60) NULL,
  `status` VARCHAR(20) NOT NULL DEFAULT 'Active',
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `notifications` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `userId` INTEGER NOT NULL,
  `type` VARCHAR(60) NOT NULL DEFAULT 'general',
  `title` VARCHAR(190) NOT NULL,
  `body` TEXT NOT NULL,
  `entityType` VARCHAR(60) NULL,
  `entityId` INTEGER NULL,
  `link` VARCHAR(255) NULL,
  `dedupeKey` VARCHAR(160) NULL,
  `priority` VARCHAR(10) NOT NULL DEFAULT 'normal',
  `readAt` DATETIME(3) NULL,
  `emailedAt` DATETIME(3) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE INDEX `notifications_userId_dedupeKey_key`(`userId`, `dedupeKey`),
  INDEX `notifications_userId_readAt_idx`(`userId`, `readAt`),
  INDEX `notifications_userId_type_createdAt_idx`(`userId`, `type`, `createdAt`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `notification_preferences` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `userId` INTEGER NOT NULL,
  `type` VARCHAR(60) NOT NULL,
  `inApp` BOOLEAN NOT NULL DEFAULT true,
  `email` BOOLEAN NOT NULL DEFAULT false,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `notification_preferences_userId_type_key`(`userId`, `type`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `escalation_rules` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `eventType` VARCHAR(60) NOT NULL,
  `afterMinutes` INTEGER NOT NULL,
  `notifyRoleKey` VARCHAR(80) NULL,
  `notifyManager` BOOLEAN NOT NULL DEFAULT true,
  `active` BOOLEAN NOT NULL DEFAULT true,
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `email_outbox` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `eventKey` VARCHAR(160) NOT NULL,
  `recipient` VARCHAR(254) NOT NULL,
  `subject` VARCHAR(190) NOT NULL,
  `body` TEXT NOT NULL,
  `status` VARCHAR(20) NOT NULL DEFAULT 'queued',
  `attempts` INTEGER NOT NULL DEFAULT 0,
  `lastError` VARCHAR(250) NULL,
  `sentAt` DATETIME(3) NULL,
  `leadId` INTEGER NULL,
  `followUpAt` DATETIME(3) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `email_outbox_eventKey_key`(`eventKey`),
  INDEX `email_outbox_status_idx`(`status`),
  INDEX `email_outbox_leadId_createdAt_idx`(`leadId`, `createdAt`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `comments` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `entityType` VARCHAR(60) NOT NULL,
  `entityId` INTEGER NOT NULL,
  `userId` INTEGER NOT NULL,
  `body` TEXT NOT NULL,
  `mentions` JSON NULL,
  `isInternal` BOOLEAN NOT NULL DEFAULT true,
  `editedAt` DATETIME(3) NULL,
  `deletedAt` DATETIME(3) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  INDEX `comments_entityType_entityId_idx`(`entityType`, `entityId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `activities` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `entityType` VARCHAR(60) NOT NULL,
  `entityId` INTEGER NOT NULL,
  `userId` INTEGER NULL,
  `kind` VARCHAR(40) NOT NULL DEFAULT 'note',
  `body` TEXT NOT NULL,
  `meta` JSON NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  INDEX `activities_entityType_entityId_createdAt_idx`(`entityType`, `entityId`, `createdAt`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `jobs` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `type` VARCHAR(80) NOT NULL,
  `payload` JSON NOT NULL,
  `uniqueKey` VARCHAR(190) NULL,
  `status` ENUM('PENDING', 'RUNNING', 'SUCCEEDED', 'FAILED', 'DEAD') NOT NULL DEFAULT 'PENDING',
  `runAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `attempts` INTEGER NOT NULL DEFAULT 0,
  `maxAttempts` INTEGER NOT NULL DEFAULT 5,
  `lockedBy` VARCHAR(80) NULL,
  `lockedAt` DATETIME(3) NULL,
  `lastError` TEXT NULL,
  `finishedAt` DATETIME(3) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE INDEX `jobs_uniqueKey_key`(`uniqueKey`),
  INDEX `jobs_status_runAt_idx`(`status`, `runAt`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `integration_settings` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `provider` VARCHAR(40) NOT NULL,
  `enabled` BOOLEAN NOT NULL DEFAULT false,
  `config` JSON NULL,
  `secretBlob` TEXT NULL,
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `integration_settings_provider_key`(`provider`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `integration_runs` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `provider` VARCHAR(40) NOT NULL,
  `operation` VARCHAR(80) NOT NULL,
  `entityType` VARCHAR(60) NULL,
  `entityId` INTEGER NULL,
  `externalId` VARCHAR(190) NULL,
  `status` VARCHAR(20) NOT NULL,
  `request` JSON NULL,
  `response` JSON NULL,
  `error` TEXT NULL,
  `durationMs` INTEGER NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  INDEX `integration_runs_provider_createdAt_idx`(`provider`, `createdAt`),
  INDEX `integration_runs_entityType_entityId_idx`(`entityType`, `entityId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `departments` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `name` VARCHAR(120) NOT NULL,
  `code` VARCHAR(20) NULL,
  `headId` INTEGER NULL,
  `parentId` INTEGER NULL,
  `active` BOOLEAN NOT NULL DEFAULT true,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `departments_name_key`(`name`),
  UNIQUE INDEX `departments_code_key`(`code`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `employees` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `employeeNo` VARCHAR(30) NOT NULL,
  `userId` INTEGER NULL,
  `name` VARCHAR(160) NOT NULL,
  `email` VARCHAR(190) NULL,
  `phone` VARCHAR(40) NULL,
  `designation` VARCHAR(120) NULL,
  `employmentType` ENUM('FULL_TIME', 'PART_TIME', 'INTERN', 'CONTRACT', 'FREELANCE') NOT NULL DEFAULT 'FULL_TIME',
  `departmentId` INTEGER NULL,
  `reportsToId` INTEGER NULL,
  `startDate` DATE NULL,
  `probationEnd` DATE NULL,
  `endDate` DATE NULL,
  `status` VARCHAR(20) NOT NULL DEFAULT 'Active',
  `skills` JSON NULL,
  `commissionRate` DECIMAL(5, 2) NULL,
  `notes` TEXT NULL,
  `archived` BOOLEAN NOT NULL DEFAULT false,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `employees_employeeNo_key`(`employeeNo`),
  UNIQUE INDEX `employees_userId_key`(`userId`),
  INDEX `employees_departmentId_idx`(`departmentId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `employee_private` (
  `employeeId` INTEGER NOT NULL,
  `legalName` VARCHAR(190) NULL,
  `nic` VARCHAR(30) NULL,
  `birthDate` DATE NULL,
  `address` TEXT NULL,
  `emergencyName` VARCHAR(160) NULL,
  `emergencyPhone` VARCHAR(40) NULL,
  `emergencyRel` VARCHAR(60) NULL,
  `education` TEXT NULL,
  `experience` TEXT NULL,
  `languages` VARCHAR(190) NULL,
  `bankName` VARCHAR(120) NULL,
  `bankBranch` VARCHAR(120) NULL,
  `accountName` VARCHAR(160) NULL,
  `accountNumber` VARCHAR(60) NULL,
  `bankDetails` TEXT NULL,
  `epfNumber` VARCHAR(40) NULL,
  `baseSalary` DECIMAL(18, 2) NULL,
  `verifiedById` INTEGER NULL,
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`employeeId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `employee_checklist_items` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `employeeId` INTEGER NOT NULL,
  `kind` VARCHAR(20) NOT NULL DEFAULT 'onboarding',
  `title` VARCHAR(190) NOT NULL,
  `done` BOOLEAN NOT NULL DEFAULT false,
  `doneAt` DATETIME(3) NULL,
  PRIMARY KEY (`id`),
  INDEX `employee_checklist_items_employeeId_idx`(`employeeId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `work_schedules` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `employeeId` INTEGER NOT NULL,
  `effectiveFrom` DATE NOT NULL,
  `weekdays` JSON NOT NULL,
  `startTime` VARCHAR(5) NULL,
  `endTime` VARCHAR(5) NULL,
  `breakMinutes` INTEGER NOT NULL DEFAULT 30,
  `dailyMinutes` INTEGER NOT NULL DEFAULT 480,
  `workMode` VARCHAR(40) NOT NULL DEFAULT 'Fixed hours',
  PRIMARY KEY (`id`),
  INDEX `work_schedules_employeeId_effectiveFrom_idx`(`employeeId`, `effectiveFrom`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `leave_types` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `name` VARCHAR(60) NOT NULL,
  `annualDays` DECIMAL(5, 1) NOT NULL DEFAULT 0,
  `paid` BOOLEAN NOT NULL DEFAULT true,
  `active` BOOLEAN NOT NULL DEFAULT true,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `leave_types_name_key`(`name`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `leave_requests` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `employeeId` INTEGER NOT NULL,
  `leaveTypeId` INTEGER NOT NULL,
  `startDate` DATE NOT NULL,
  `endDate` DATE NOT NULL,
  `days` DECIMAL(5, 1) NOT NULL,
  `reason` TEXT NULL,
  `status` ENUM('PENDING', 'APPROVED', 'REJECTED', 'CHANGES_REQUESTED', 'CANCELLED') NOT NULL DEFAULT 'PENDING',
  `approvalId` INTEGER NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  INDEX `leave_requests_employeeId_startDate_idx`(`employeeId`, `startDate`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `holidays` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `date` DATE NOT NULL,
  `name` VARCHAR(120) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `holidays_date_key`(`date`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `employee_reviews` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `employeeId` INTEGER NOT NULL,
  `reviewerId` INTEGER NULL,
  `period` VARCHAR(20) NOT NULL,
  `rating` INTEGER NULL,
  `quality` INTEGER NULL,
  `strengths` TEXT NULL,
  `improvements` TEXT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `company_policies` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `title` VARCHAR(190) NOT NULL,
  `body` TEXT NULL,
  `settings` JSON NULL,
  `enabled` BOOLEAN NOT NULL DEFAULT true,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `courses` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `title` VARCHAR(190) NOT NULL,
  `material` LONGTEXT NULL,
  `videoUrl` VARCHAR(255) NULL,
  `question` TEXT NULL,
  `choices` JSON NULL,
  `correct` INTEGER NULL,
  `practical` TEXT NULL,
  `version` INTEGER NOT NULL DEFAULT 1,
  `status` VARCHAR(20) NOT NULL DEFAULT 'Active',
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `course_assignments` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `courseId` INTEGER NOT NULL,
  `employeeId` INTEGER NOT NULL,
  `dueDate` DATE NULL,
  `required` BOOLEAN NOT NULL DEFAULT true,
  `status` VARCHAR(20) NOT NULL DEFAULT 'Assigned',
  `attempts` INTEGER NOT NULL DEFAULT 0,
  `startedAt` DATETIME(3) NULL,
  `completedAt` DATETIME(3) NULL,
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `attendance_records` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `userId` INTEGER NOT NULL,
  `workDate` DATE NOT NULL,
  `clockInAt` DATETIME(3) NOT NULL,
  `clockOutAt` DATETIME(3) NULL,
  `lastActivityAt` DATETIME(3) NULL,
  `autoClockedOut` BOOLEAN NOT NULL DEFAULT false,
  `breakMinutes` INTEGER NOT NULL DEFAULT 0,
  `source` VARCHAR(20) NOT NULL DEFAULT 'web',
  `note` TEXT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  INDEX `attendance_records_userId_workDate_idx`(`userId`, `workDate`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `attendance_breaks` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `attendanceId` INTEGER NOT NULL,
  `startedAt` DATETIME(3) NOT NULL,
  `endedAt` DATETIME(3) NULL,
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `time_entries` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `userId` INTEGER NOT NULL,
  `departmentId` INTEGER NULL,
  `clientId` INTEGER NULL,
  `projectId` INTEGER NULL,
  `taskId` INTEGER NULL,
  `campaignId` INTEGER NULL,
  `contentItemId` INTEGER NULL,
  `serviceCategoryId` INTEGER NULL,
  `timesheetId` INTEGER NULL,
  `description` TEXT NULL,
  `source` ENUM('TIMER', 'MANUAL', 'IMPORTED') NOT NULL DEFAULT 'TIMER',
  `status` ENUM('RUNNING', 'PAUSED', 'STOPPED') NOT NULL DEFAULT 'STOPPED',
  `startedAt` DATETIME(3) NOT NULL,
  `endedAt` DATETIME(3) NULL,
  `durationMinutes` INTEGER NOT NULL DEFAULT 0,
  `billable` BOOLEAN NOT NULL DEFAULT true,
  `overtime` BOOLEAN NOT NULL DEFAULT false,
  `locked` BOOLEAN NOT NULL DEFAULT false,
  `costAmount` DECIMAL(18, 2) NULL,
  `billAmount` DECIMAL(18, 2) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  INDEX `time_entries_userId_startedAt_idx`(`userId`, `startedAt`),
  INDEX `time_entries_projectId_idx`(`projectId`),
  INDEX `time_entries_taskId_idx`(`taskId`),
  INDEX `time_entries_clientId_idx`(`clientId`),
  INDEX `time_entries_status_idx`(`status`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `time_segments` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `timeEntryId` INTEGER NOT NULL,
  `startedAt` DATETIME(3) NOT NULL,
  `endedAt` DATETIME(3) NULL,
  PRIMARY KEY (`id`),
  INDEX `time_segments_timeEntryId_idx`(`timeEntryId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `timesheets` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `userId` INTEGER NOT NULL,
  `periodType` VARCHAR(10) NOT NULL DEFAULT 'weekly',
  `periodStart` DATE NOT NULL,
  `periodEnd` DATE NOT NULL,
  `status` ENUM('DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED', 'CORRECTION_REQUESTED') NOT NULL DEFAULT 'DRAFT',
  `totalMinutes` INTEGER NOT NULL DEFAULT 0,
  `billableMinutes` INTEGER NOT NULL DEFAULT 0,
  `overtimeMinutes` INTEGER NOT NULL DEFAULT 0,
  `submittedAt` DATETIME(3) NULL,
  `reviewedById` INTEGER NULL,
  `reviewedAt` DATETIME(3) NULL,
  `reviewNote` TEXT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `timesheets_userId_periodType_periodStart_key`(`userId`, `periodType`, `periodStart`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `time_corrections` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `timeEntryId` INTEGER NOT NULL,
  `requestedById` INTEGER NOT NULL,
  `reason` TEXT NOT NULL,
  `before` JSON NOT NULL,
  `after` JSON NOT NULL,
  `status` ENUM('PENDING', 'APPROVED', 'REJECTED', 'CHANGES_REQUESTED', 'CANCELLED') NOT NULL DEFAULT 'PENDING',
  `decidedById` INTEGER NULL,
  `decidedAt` DATETIME(3) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `labour_rates` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `employeeId` INTEGER NOT NULL,
  `effectiveFrom` DATE NOT NULL,
  `hourlyCost` DECIMAL(18, 2) NOT NULL,
  `internalRate` DECIMAL(18, 2) NULL,
  `billingRate` DECIMAL(18, 2) NULL,
  `overtimeMultiplier` DECIMAL(4, 2) NOT NULL DEFAULT 1.5,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE INDEX `labour_rates_employeeId_effectiveFrom_key`(`employeeId`, `effectiveFrom`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `industries` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `name` VARCHAR(120) NOT NULL,
  `catalogueKey` VARCHAR(60) NULL,
  `subtypes` TEXT NULL,
  `notes` TEXT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE INDEX `industries_name_key`(`name`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `clients` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `referenceNo` VARCHAR(40) NOT NULL,
  `name` VARCHAR(190) NOT NULL,
  `industryId` INTEGER NULL,
  `email` VARCHAR(190) NULL,
  `phone` VARCHAR(60) NULL,
  `website` VARCHAR(255) NULL,
  `address` TEXT NULL,
  `tin` VARCHAR(40) NULL,
  `registrationNo` VARCHAR(60) NULL,
  `vatNumber` VARCHAR(40) NULL,
  `phone2` VARCHAR(60) NULL,
  `billingAddress` TEXT NULL,
  `billingType` VARCHAR(30) NULL,
  `billingNotes` TEXT NULL,
  `billingEmail` VARCHAR(190) NULL,
  `budget` DECIMAL(18, 2) NULL,
  `requirements` TEXT NULL,
  `accountManagerId` INTEGER NULL,
  `sourceLeadId` INTEGER NULL,
  `status` VARCHAR(20) NOT NULL DEFAULT 'Active',
  `notes` TEXT NULL,
  `archived` BOOLEAN NOT NULL DEFAULT false,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `clients_referenceNo_key`(`referenceNo`),
  UNIQUE INDEX `clients_sourceLeadId_key`(`sourceLeadId`),
  INDEX `clients_industryId_idx`(`industryId`),
  INDEX `clients_accountManagerId_idx`(`accountManagerId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `client_contacts` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `clientId` INTEGER NOT NULL,
  `name` VARCHAR(160) NOT NULL,
  `role` VARCHAR(120) NULL,
  `email` VARCHAR(190) NULL,
  `phone` VARCHAR(60) NULL,
  `isPrimary` BOOLEAN NOT NULL DEFAULT false,
  `isApprover` BOOLEAN NOT NULL DEFAULT false,
  `phone2` VARCHAR(60) NULL,
  `isBilling` BOOLEAN NOT NULL DEFAULT false,
  PRIMARY KEY (`id`),
  INDEX `client_contacts_clientId_idx`(`clientId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `client_social_profiles` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `clientId` INTEGER NOT NULL,
  `platform` VARCHAR(30) NOT NULL,
  `url` VARCHAR(255) NOT NULL,
  `handle` VARCHAR(120) NULL,
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `pipeline_stages` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `key` VARCHAR(40) NOT NULL,
  `name` VARCHAR(60) NOT NULL,
  `position` INTEGER NOT NULL,
  `probability` INTEGER NOT NULL DEFAULT 0,
  `isWon` BOOLEAN NOT NULL DEFAULT false,
  `isLost` BOOLEAN NOT NULL DEFAULT false,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `pipeline_stages_key_key`(`key`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `leads` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `referenceNo` VARCHAR(40) NOT NULL,
  `name` VARCHAR(190) NOT NULL,
  `contactPerson` VARCHAR(190) NULL,
  `phone` VARCHAR(60) NULL,
  `email` VARCHAR(190) NULL,
  `industryId` INTEGER NULL,
  `packageId` INTEGER NULL,
  `stageId` INTEGER NOT NULL,
  `source` VARCHAR(60) NULL,
  `department` VARCHAR(60) NULL,
  `budget` DECIMAL(18, 2) NULL,
  `winProbability` INTEGER NULL,
  `requirements` TEXT NULL,
  `nextFollowUpAt` DATETIME(3) NULL,
  `followUpStatus` VARCHAR(20) NULL,
  `lastFollowUpAt` DATETIME(3) NULL,
  `followUpClosedAt` DATETIME(3) NULL,
  `followUpClosedById` INTEGER NULL,
  `lostReason` TEXT NULL,
  `lostAt` DATE NULL,
  `holdUntil` DATE NULL,
  `ownerId` INTEGER NULL,
  `clientId` INTEGER NULL,
  `notes` TEXT NULL,
  `selectedServices` JSON NULL,
  `campaignId` INTEGER NULL,
  `campaignStatus` VARCHAR(40) NULL,
  `statusReason` TEXT NULL,
  `salesTrack` VARCHAR(20) NULL,
  `metaLeadId` VARCHAR(80) NULL,
  `jobTitle` VARCHAR(120) NULL,
  `businessType` VARCHAR(120) NULL,
  `marketingGoal` TEXT NULL,
  `screeningNotes` TEXT NULL,
  `intakeData` JSON NULL,
  `introSentAt` DATETIME(3) NULL,
  `infoPackSentAt` DATETIME(3) NULL,
  `respondedAt` DATETIME(3) NULL,
  `callBookedAt` DATETIME(3) NULL,
  `lastCallAt` DATETIME(3) NULL,
  `lastCallOutcome` VARCHAR(40) NULL,
  `commMethod` VARCHAR(20) NULL,
  `priority` VARCHAR(10) NULL,
  `researchId` INTEGER NULL,
  `assignedAt` DATETIME(3) NULL,
  `approvedById` INTEGER NULL,
  `approvedAt` DATETIME(3) NULL,
  `approvalRemarks` TEXT NULL,
  `stageEnteredAt` DATETIME(3) NULL,
  `assignedById` INTEGER NULL,
  `createdById` INTEGER NULL,
  `lostCategory` VARCHAR(60) NULL,
  `lostDetails` JSON NULL,
  `legacy` BOOLEAN NOT NULL DEFAULT false,
  `legacyContact` BOOLEAN NOT NULL DEFAULT false,
  `archived` BOOLEAN NOT NULL DEFAULT false,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `leads_referenceNo_key`(`referenceNo`),
  UNIQUE INDEX `leads_metaLeadId_key`(`metaLeadId`),
  UNIQUE INDEX `leads_researchId_key`(`researchId`),
  INDEX `leads_stageId_idx`(`stageId`),
  INDEX `leads_ownerId_idx`(`ownerId`),
  INDEX `leads_createdById_idx`(`createdById`),
  INDEX `leads_nextFollowUpAt_idx`(`nextFollowUpAt`),
  INDEX `leads_campaignId_campaignStatus_idx`(`campaignId`, `campaignStatus`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `lead_import_batches` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `token` CHAR(64) NOT NULL,
  `userId` INTEGER NOT NULL,
  `payload` JSON NOT NULL,
  `result` JSON NULL,
  `expiresAt` DATETIME(3) NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE INDEX `lead_import_batches_token_key`(`token`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `quotations` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `number` VARCHAR(40) NOT NULL,
  `leadId` INTEGER NULL,
  `clientId` INTEGER NULL,
  `packageId` INTEGER NULL,
  `title` VARCHAR(190) NOT NULL,
  `currency` CHAR(3) NOT NULL DEFAULT 'LKR',
  `subtotal` DECIMAL(18, 2) NOT NULL DEFAULT 0,
  `discount` DECIMAL(18, 2) NOT NULL DEFAULT 0,
  `taxAmount` DECIMAL(18, 2) NOT NULL DEFAULT 0,
  `total` DECIMAL(18, 2) NOT NULL DEFAULT 0,
  `validUntil` DATE NULL,
  `status` VARCHAR(20) NOT NULL DEFAULT 'Draft',
  `terms` TEXT NULL,
  `createdById` INTEGER NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `quotations_number_key`(`number`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `quotation_items` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `quotationId` INTEGER NOT NULL,
  `serviceId` INTEGER NULL,
  `description` VARCHAR(255) NOT NULL,
  `quantity` DECIMAL(12, 3) NOT NULL DEFAULT 1,
  `unitPrice` DECIMAL(18, 2) NOT NULL,
  `discount` DECIMAL(18, 2) NOT NULL DEFAULT 0,
  `taxRate` DECIMAL(5, 2) NOT NULL DEFAULT 0,
  `lineTotal` DECIMAL(18, 2) NOT NULL,
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `proposals` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `referenceNo` VARCHAR(40) NOT NULL,
  `name` VARCHAR(190) NOT NULL,
  `leadId` INTEGER NULL,
  `clientId` INTEGER NULL,
  `packageId` INTEGER NULL,
  `industryId` INTEGER NULL,
  `proposalUrl` VARCHAR(255) NULL,
  `amount` DECIMAL(18, 2) NULL,
  `status` VARCHAR(20) NOT NULL DEFAULT 'Draft',
  `validUntil` DATE NULL,
  `scope` TEXT NULL,
  `paymentTerms` TEXT NULL,
  `department` VARCHAR(60) NULL,
  `serviceCategory` VARCHAR(60) NULL,
  `notes` TEXT NULL,
  `selectedServices` JSON NULL,
  `version` INTEGER NOT NULL DEFAULT 1,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `proposals_referenceNo_key`(`referenceNo`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `contracts` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `clientId` INTEGER NULL,
  `projectId` INTEGER NULL,
  `title` VARCHAR(190) NOT NULL,
  `department` VARCHAR(60) NULL,
  `startDate` DATE NULL,
  `endDate` DATE NULL,
  `serviceFee` DECIMAL(18, 2) NULL,
  `adBudget` DECIMAL(18, 2) NULL,
  `terms` TEXT NULL,
  `evidenceRef` VARCHAR(120) NULL,
  `assignedUserIds` JSON NULL,
  `status` VARCHAR(20) NOT NULL DEFAULT 'Draft',
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `sales_deals` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `title` VARCHAR(190) NOT NULL,
  `leadId` INTEGER NULL,
  `clientId` INTEGER NULL,
  `ownerUserId` INTEGER NULL,
  `employeeId` INTEGER NULL,
  `projectId` INTEGER NULL,
  `value` DECIMAL(18, 2) NOT NULL DEFAULT 0,
  `probability` INTEGER NOT NULL DEFAULT 0,
  `status` VARCHAR(20) NOT NULL DEFAULT 'Open',
  `closedAt` DATETIME(3) NULL,
  `lostReason` TEXT NULL,
  `data` JSON NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `sales_calls` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `userId` INTEGER NOT NULL,
  `leadId` INTEGER NULL,
  `callAt` DATETIME(3) NOT NULL,
  `duration` INTEGER NOT NULL DEFAULT 0,
  `outcome` VARCHAR(60) NULL,
  `notes` TEXT NULL,
  `status` VARCHAR(20) NOT NULL DEFAULT 'Submitted',
  `reviewNote` TEXT NULL,
  `rate` DECIMAL(18, 2) NOT NULL DEFAULT 0,
  `reviewerId` INTEGER NULL,
  `contactPerson` VARCHAR(190) NULL,
  `customerResponse` TEXT NULL,
  `requirements` TEXT NULL,
  `objections` TEXT NULL,
  `followUpDate` DATE NULL,
  `remarks` TEXT NULL,
  `data` JSON NULL,
  `recordingUrl` VARCHAR(500) NULL,
  `recordingConfirmed` BOOLEAN NOT NULL DEFAULT false,
  `contactNumber` VARCHAR(40) NULL,
  `durationSeconds` INTEGER NULL,
  `purpose` VARCHAR(20) NULL,
  `stageKey` VARCHAR(40) NULL,
  `meetingStatus` VARCHAR(40) NULL,
  `noMeetingReason` TEXT NULL,
  `packageStatus` VARCHAR(40) NULL,
  `nextAction` VARCHAR(500) NULL,
  `validatedAt` DATETIME(3) NULL,
  `voidedAt` DATETIME(3) NULL,
  `voidedById` INTEGER NULL,
  `voidReason` TEXT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  INDEX `sales_calls_userId_callAt_idx`(`userId`, `callAt`),
  INDEX `sales_calls_purpose_validatedAt_idx`(`purpose`, `validatedAt`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `sales_rates` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `userId` INTEGER NOT NULL,
  `startDate` DATE NOT NULL,
  `ratePerCall` DECIMAL(18, 2) NOT NULL,
  `target` INTEGER NULL,
  `hours` DECIMAL(5, 2) NULL,
  `cycle` VARCHAR(20) NOT NULL DEFAULT 'Weekly',
  `note` TEXT NULL,
  PRIMARY KEY (`id`),
  INDEX `sales_rates_userId_startDate_idx`(`userId`, `startDate`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `sales_targets` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `userId` INTEGER NOT NULL,
  `periodStart` DATE NOT NULL,
  `periodEnd` DATE NOT NULL,
  `metric` VARCHAR(20) NOT NULL DEFAULT 'revenue',
  `target` DECIMAL(18, 2) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `sales_targets_userId_metric_periodStart_key`(`userId`, `metric`, `periodStart`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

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
  PRIMARY KEY (`id`),
  UNIQUE INDEX `target_categories_key_key`(`key`),
  UNIQUE INDEX `target_categories_name_key`(`name`)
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
  PRIMARY KEY (`id`),
  UNIQUE INDEX `target_kpis_key_key`(`key`),
  INDEX `target_kpis_categoryId_idx`(`categoryId`)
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
  PRIMARY KEY (`id`),
  UNIQUE INDEX `target_teams_name_key`(`name`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `target_team_members` (
  `teamId` INTEGER NOT NULL,
  `userId` INTEGER NOT NULL,
  PRIMARY KEY (`teamId`, `userId`),
  INDEX `target_team_members_userId_idx`(`userId`)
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
  PRIMARY KEY (`id`),
  INDEX `targets_status_periodType_startDate_idx`(`status`, `periodType`, `startDate`),
  INDEX `targets_userId_idx`(`userId`),
  INDEX `targets_teamId_idx`(`teamId`),
  INDEX `targets_departmentId_idx`(`departmentId`),
  INDEX `targets_familyId_idx`(`familyId`),
  INDEX `targets_parentId_idx`(`parentId`)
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
  PRIMARY KEY (`id`),
  UNIQUE INDEX `target_entries_familyId_reference_key`(`familyId`, `reference`),
  INDEX `target_entries_familyId_status_entryDate_idx`(`familyId`, `status`, `entryDate`),
  INDEX `target_entries_status_createdAt_idx`(`status`, `createdAt`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `sales_commissions` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `employeeId` INTEGER NULL,
  `sourceType` VARCHAR(30) NOT NULL,
  `sourceId` INTEGER NULL,
  `amount` DECIMAL(18, 2) NOT NULL,
  `journalId` INTEGER NULL,
  `paidJournalId` INTEGER NULL,
  `voidJournalId` INTEGER NULL,
  `status` VARCHAR(20) NOT NULL DEFAULT 'Accrued',
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `message_templates` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `name` VARCHAR(120) NOT NULL,
  `category` VARCHAR(40) NOT NULL DEFAULT 'general',
  `channel` VARCHAR(20) NOT NULL DEFAULT 'whatsapp',
  `body` TEXT NOT NULL,
  `version` INTEGER NOT NULL DEFAULT 1,
  `active` BOOLEAN NOT NULL DEFAULT true,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `library_items` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `name` VARCHAR(190) NOT NULL,
  `category` VARCHAR(60) NULL,
  `industryId` INTEGER NULL,
  `serviceCategory` VARCHAR(60) NULL,
  `audience` VARCHAR(60) NULL,
  `body` LONGTEXT NULL,
  `url` VARCHAR(255) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `demos` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `name` VARCHAR(190) NOT NULL,
  `industryId` INTEGER NULL,
  `url` VARCHAR(255) NOT NULL,
  `notes` TEXT NULL,
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `meetings` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `title` VARCHAR(190) NOT NULL,
  `clientId` INTEGER NULL,
  `leadId` INTEGER NULL,
  `projectId` INTEGER NULL,
  `organizerId` INTEGER NOT NULL,
  `startAt` DATETIME(3) NOT NULL,
  `endAt` DATETIME(3) NOT NULL,
  `location` VARCHAR(255) NULL,
  `notes` TEXT NULL,
  `googleEventId` VARCHAR(190) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  INDEX `meetings_startAt_idx`(`startAt`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `meeting_attendees` (
  `meetingId` INTEGER NOT NULL,
  `userId` INTEGER NOT NULL,
  PRIMARY KEY (`meetingId`, `userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `service_categories` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `name` VARCHAR(80) NOT NULL,
  `description` TEXT NULL,
  `departmentKey` VARCHAR(60) NULL,
  `active` BOOLEAN NOT NULL DEFAULT true,
  `position` INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `service_categories_name_key`(`name`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `tax_rates` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `name` VARCHAR(60) NOT NULL,
  `rate` DECIMAL(5, 2) NOT NULL,
  `accountCode` VARCHAR(20) NOT NULL DEFAULT '2200',
  `active` BOOLEAN NOT NULL DEFAULT true,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `tax_rates_name_key`(`name`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `services` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `code` VARCHAR(40) NULL,
  `name` VARCHAR(190) NOT NULL,
  `categoryId` INTEGER NULL,
  `industryId` INTEGER NULL,
  `description` TEXT NULL,
  `basis` VARCHAR(20) NOT NULL DEFAULT 'one-time',
  `priceType` VARCHAR(20) NOT NULL DEFAULT 'Fixed',
  `standardPrice` DECIMAL(18, 2) NOT NULL DEFAULT 0,
  `allowCustomPrice` BOOLEAN NOT NULL DEFAULT true,
  `durationDays` INTEGER NULL,
  `deliverables` JSON NULL,
  `requiredRoles` JSON NULL,
  `taxRateId` INTEGER NULL,
  `terms` TEXT NULL,
  `isAddon` BOOLEAN NOT NULL DEFAULT false,
  `templateId` INTEGER NULL,
  `status` VARCHAR(20) NOT NULL DEFAULT 'Active',
  `priceVersion` VARCHAR(40) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `services_code_key`(`code`),
  INDEX `services_categoryId_idx`(`categoryId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `service_packages` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `code` VARCHAR(40) NULL,
  `name` VARCHAR(190) NOT NULL,
  `kind` VARCHAR(20) NOT NULL DEFAULT 'standard',
  `clientId` INTEGER NULL,
  `industryId` INTEGER NULL,
  `serviceCategory` VARCHAR(60) NULL,
  `tier` VARCHAR(40) NULL,
  `billingCycle` VARCHAR(20) NOT NULL DEFAULT 'one-time',
  `priceType` VARCHAR(20) NOT NULL DEFAULT 'Fixed',
  `price` DECIMAL(18, 2) NOT NULL DEFAULT 0,
  `discount` DECIMAL(18, 2) NOT NULL DEFAULT 0,
  `promoLabel` VARCHAR(120) NULL,
  `validFrom` DATE NULL,
  `validUntil` DATE NULL,
  `features` TEXT NULL,
  `idealFor` TEXT NULL,
  `exclusions` TEXT NULL,
  `terms` TEXT NULL,
  `deliverables` JSON NULL,
  `priceVersion` VARCHAR(40) NULL,
  `status` VARCHAR(20) NOT NULL DEFAULT 'Active',
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `service_packages_code_key`(`code`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `service_package_items` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `packageId` INTEGER NOT NULL,
  `serviceId` INTEGER NOT NULL,
  `quantity` DECIMAL(12, 3) NOT NULL DEFAULT 1,
  `unitPrice` DECIMAL(18, 2) NULL,
  `isAddon` BOOLEAN NOT NULL DEFAULT false,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `service_package_items_packageId_serviceId_key`(`packageId`, `serviceId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `client_subscriptions` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `clientId` INTEGER NOT NULL,
  `packageId` INTEGER NOT NULL,
  `status` VARCHAR(20) NOT NULL DEFAULT 'Active',
  `billingCycle` VARCHAR(20) NOT NULL DEFAULT 'monthly',
  `price` DECIMAL(18, 2) NOT NULL,
  `startDate` DATE NOT NULL,
  `endDate` DATE NULL,
  `renewalDate` DATE NULL,
  `autoRenew` BOOLEAN NOT NULL DEFAULT false,
  `replacesId` INTEGER NULL,
  `amendments` JSON NULL,
  `cycleNo` INTEGER NOT NULL DEFAULT 1,
  `requiresAgreement` BOOLEAN NOT NULL DEFAULT false,
  `agreementAcceptedAt` DATETIME(3) NULL,
  `requiresPayment` BOOLEAN NOT NULL DEFAULT false,
  `paymentConfirmedAt` DATETIME(3) NULL,
  `adBudget` DECIMAL(18, 2) NULL,
  `notes` TEXT NULL,
  `createdById` INTEGER NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  INDEX `client_subscriptions_clientId_idx`(`clientId`),
  INDEX `client_subscriptions_renewalDate_idx`(`renewalDate`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `project_templates` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `name` VARCHAR(120) NOT NULL,
  `projectType` VARCHAR(40) NOT NULL,
  `serviceCategoryId` INTEGER NULL,
  `description` TEXT NULL,
  `active` BOOLEAN NOT NULL DEFAULT true,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE INDEX `project_templates_name_key`(`name`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `project_template_tasks` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `templateId` INTEGER NOT NULL,
  `position` INTEGER NOT NULL,
  `phase` VARCHAR(80) NULL,
  `title` VARCHAR(190) NOT NULL,
  `description` TEXT NULL,
  `roleKey` VARCHAR(80) NULL,
  `offsetDays` INTEGER NOT NULL DEFAULT 0,
  `durationDays` INTEGER NOT NULL DEFAULT 1,
  `estimatedHours` DECIMAL(8, 2) NOT NULL DEFAULT 0,
  `weight` INTEGER NOT NULL DEFAULT 1,
  `isMilestone` BOOLEAN NOT NULL DEFAULT false,
  `requiresApproval` BOOLEAN NOT NULL DEFAULT false,
  `dependsOn` JSON NULL,
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `projects` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `referenceNo` VARCHAR(40) NOT NULL,
  `name` VARCHAR(190) NOT NULL,
  `projectType` VARCHAR(40) NOT NULL DEFAULT 'custom',
  `clientId` INTEGER NULL,
  `managerId` INTEGER NULL,
  `departmentId` INTEGER NULL,
  `packageId` INTEGER NULL,
  `subscriptionId` INTEGER NULL,
  `proposalId` INTEGER NULL,
  `templateId` INTEGER NULL,
  `description` TEXT NULL,
  `objectives` TEXT NULL,
  `scope` TEXT NULL,
  `acceptanceCriteria` TEXT NULL,
  `requirements` TEXT NULL,
  `startDate` DATE NULL,
  `dueDate` DATE NULL,
  `contractValue` DECIMAL(18, 2) NOT NULL DEFAULT 0,
  `budget` DECIMAL(18, 2) NOT NULL DEFAULT 0,
  `estimatedHours` DECIMAL(10, 2) NOT NULL DEFAULT 0,
  `priority` ENUM('LOW', 'NORMAL', 'HIGH', 'URGENT') NOT NULL DEFAULT 'NORMAL',
  `status` VARCHAR(30) NOT NULL DEFAULT 'Planning',
  `progress` DECIMAL(5, 2) NOT NULL DEFAULT 0,
  `warrantyEndsAt` DATE NULL,
  `closedAt` DATETIME(3) NULL,
  `boardLists` JSON NULL,
  `notes` TEXT NULL,
  `archived` BOOLEAN NOT NULL DEFAULT false,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `projects_referenceNo_key`(`referenceNo`),
  INDEX `projects_clientId_idx`(`clientId`),
  INDEX `projects_managerId_idx`(`managerId`),
  INDEX `projects_status_idx`(`status`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `project_members` (
  `projectId` INTEGER NOT NULL,
  `userId` INTEGER NOT NULL,
  `role` VARCHAR(30) NOT NULL DEFAULT 'member',
  `allocationPct` INTEGER NOT NULL DEFAULT 100,
  PRIMARY KEY (`projectId`, `userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `milestones` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `projectId` INTEGER NOT NULL,
  `name` VARCHAR(190) NOT NULL,
  `description` TEXT NULL,
  `dueDate` DATE NULL,
  `weight` INTEGER NOT NULL DEFAULT 1,
  `completionRule` TEXT NULL,
  `requiresApproval` BOOLEAN NOT NULL DEFAULT false,
  `paymentAmount` DECIMAL(18, 2) NULL,
  `status` VARCHAR(20) NOT NULL DEFAULT 'Pending',
  `responsibleIds` JSON NULL,
  `dependsOnId` INTEGER NULL,
  `completedAt` DATETIME(3) NULL,
  `approvedById` INTEGER NULL,
  `position` INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`),
  INDEX `milestones_projectId_idx`(`projectId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `tasks` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `referenceNo` VARCHAR(40) NULL,
  `projectId` INTEGER NULL,
  `parentId` INTEGER NULL,
  `milestoneId` INTEGER NULL,
  `contentItemId` INTEGER NULL,
  `title` VARCHAR(255) NOT NULL,
  `description` TEXT NULL,
  `status` VARCHAR(30) NOT NULL DEFAULT 'To do',
  `boardColumn` VARCHAR(120) NULL,
  `priority` ENUM('LOW', 'NORMAL', 'HIGH', 'URGENT') NOT NULL DEFAULT 'NORMAL',
  `startDate` DATE NULL,
  `dueDate` DATE NULL,
  `dueTime` VARCHAR(5) NULL,
  `estimatedHours` DECIMAL(8, 2) NOT NULL DEFAULT 0,
  `actualMinutes` INTEGER NOT NULL DEFAULT 0,
  `completionPct` INTEGER NOT NULL DEFAULT 0,
  `weight` INTEGER NOT NULL DEFAULT 1,
  `requiresApproval` BOOLEAN NOT NULL DEFAULT false,
  `approvalStatus` VARCHAR(20) NULL,
  `recurrenceRule` VARCHAR(120) NULL,
  `tags` JSON NULL,
  `checklist` JSON NULL,
  `position` INTEGER NOT NULL DEFAULT 0,
  `legacyMeta` JSON NULL,
  `completedAt` DATETIME(3) NULL,
  `createdById` INTEGER NULL,
  `archived` BOOLEAN NOT NULL DEFAULT false,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `tasks_referenceNo_key`(`referenceNo`),
  INDEX `tasks_projectId_status_idx`(`projectId`, `status`),
  INDEX `tasks_dueDate_idx`(`dueDate`),
  INDEX `tasks_parentId_idx`(`parentId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `task_assignees` (
  `taskId` INTEGER NOT NULL,
  `userId` INTEGER NOT NULL,
  `role` VARCHAR(20) NOT NULL DEFAULT 'assignee',
  PRIMARY KEY (`taskId`, `userId`, `role`),
  INDEX `task_assignees_userId_idx`(`userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `task_dependencies` (
  `taskId` INTEGER NOT NULL,
  `dependsOnId` INTEGER NOT NULL,
  `type` VARCHAR(20) NOT NULL DEFAULT 'finish_to_start',
  PRIMARY KEY (`taskId`, `dependsOnId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `project_risks` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `projectId` INTEGER NOT NULL,
  `kind` VARCHAR(20) NOT NULL DEFAULT 'risk',
  `category` VARCHAR(40) NULL,
  `title` VARCHAR(190) NOT NULL,
  `description` TEXT NULL,
  `severity` INTEGER NOT NULL DEFAULT 2,
  `probability` INTEGER NOT NULL DEFAULT 2,
  `ownerId` INTEGER NULL,
  `plan` TEXT NULL,
  `dueDate` DATE NULL,
  `status` VARCHAR(20) NOT NULL DEFAULT 'Open',
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `change_requests` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `projectId` INTEGER NOT NULL,
  `title` VARCHAR(190) NOT NULL,
  `reason` TEXT NULL,
  `originalScope` TEXT NULL,
  `additionalScope` TEXT NULL,
  `estimatedCost` DECIMAL(18, 2) NOT NULL DEFAULT 0,
  `estimatedHours` DECIMAL(8, 2) NOT NULL DEFAULT 0,
  `deadlineImpactDays` INTEGER NOT NULL DEFAULT 0,
  `internalStatus` ENUM('PENDING', 'APPROVED', 'REJECTED', 'CHANGES_REQUESTED', 'CANCELLED') NOT NULL DEFAULT 'PENDING',
  `clientStatus` ENUM('PENDING', 'APPROVED', 'REJECTED', 'CHANGES_REQUESTED', 'CANCELLED') NOT NULL DEFAULT 'PENDING',
  `implementation` VARCHAR(20) NOT NULL DEFAULT 'Not started',
  `requestedBy` VARCHAR(160) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `project_checklist_items` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `projectId` INTEGER NOT NULL,
  `kind` VARCHAR(20) NOT NULL DEFAULT 'handover',
  `title` VARCHAR(190) NOT NULL,
  `done` BOOLEAN NOT NULL DEFAULT false,
  `doneAt` DATETIME(3) NULL,
  `doneById` INTEGER NULL,
  `notes` TEXT NULL,
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `approval_policies` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `type` VARCHAR(40) NOT NULL,
  `name` VARCHAR(120) NOT NULL,
  `active` BOOLEAN NOT NULL DEFAULT true,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `approval_policies_type_key`(`type`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `approval_policy_stages` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `policyId` INTEGER NOT NULL,
  `position` INTEGER NOT NULL,
  `name` VARCHAR(120) NOT NULL,
  `roleKey` VARCHAR(80) NULL,
  `userId` INTEGER NULL,
  `useManager` BOOLEAN NOT NULL DEFAULT false,
  `useClient` BOOLEAN NOT NULL DEFAULT false,
  `dueHours` INTEGER NOT NULL DEFAULT 48,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `approval_policy_stages_policyId_position_key`(`policyId`, `position`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `approval_requests` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `type` VARCHAR(40) NOT NULL,
  `entityType` VARCHAR(60) NOT NULL,
  `entityId` INTEGER NOT NULL,
  `title` VARCHAR(255) NOT NULL,
  `summary` TEXT NULL,
  `requestedById` INTEGER NOT NULL,
  `currentStage` INTEGER NOT NULL DEFAULT 1,
  `totalStages` INTEGER NOT NULL DEFAULT 1,
  `status` ENUM('PENDING', 'APPROVED', 'REJECTED', 'CHANGES_REQUESTED', 'CANCELLED') NOT NULL DEFAULT 'PENDING',
  `dueAt` DATETIME(3) NULL,
  `payloadHash` CHAR(64) NULL,
  `decidedAt` DATETIME(3) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  INDEX `approval_requests_entityType_entityId_idx`(`entityType`, `entityId`),
  INDEX `approval_requests_status_type_idx`(`status`, `type`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `approval_steps` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `requestId` INTEGER NOT NULL,
  `stage` INTEGER NOT NULL,
  `name` VARCHAR(120) NOT NULL,
  `assigneeId` INTEGER NULL,
  `roleKey` VARCHAR(80) NULL,
  `isClient` BOOLEAN NOT NULL DEFAULT false,
  `decision` ENUM('PENDING', 'APPROVED', 'REJECTED', 'CHANGES_REQUESTED', 'CANCELLED') NOT NULL DEFAULT 'PENDING',
  `comment` TEXT NULL,
  `decidedById` INTEGER NULL,
  `decidedAt` DATETIME(3) NULL,
  `dueAt` DATETIME(3) NULL,
  PRIMARY KEY (`id`),
  INDEX `approval_steps_assigneeId_decision_idx`(`assigneeId`, `decision`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `social_client_profiles` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `clientId` INTEGER NOT NULL,
  `businessDescription` TEXT NULL,
  `targetAudience` TEXT NULL,
  `targetLocations` TEXT NULL,
  `objectives` TEXT NULL,
  `competitors` TEXT NULL,
  `brandGuidelines` TEXT NULL,
  `brandColours` JSON NULL,
  `typography` VARCHAR(190) NULL,
  `adLanguage` VARCHAR(120) NULL,
  `monthlyBudget` DECIMAL(18, 2) NULL,
  `adBudget` DECIMAL(18, 2) NULL,
  `packageId` INTEGER NULL,
  `timezone` VARCHAR(64) NOT NULL DEFAULT 'Asia/Colombo',
  `status` VARCHAR(20) NOT NULL DEFAULT 'Onboarding',
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `social_client_profiles_clientId_key`(`clientId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `social_team_members` (
  `profileId` INTEGER NOT NULL,
  `userId` INTEGER NOT NULL,
  `role` VARCHAR(30) NOT NULL,
  PRIMARY KEY (`profileId`, `userId`, `role`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `marketing_plans` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `clientId` INTEGER NOT NULL,
  `projectId` INTEGER NULL,
  `month` CHAR(7) NOT NULL,
  `cycleStart` DATE NULL,
  `weeks` INTEGER NULL,
  `objectives` TEXT NULL,
  `strategy` TEXT NULL,
  `contentPillars` JSON NULL,
  `audienceResearch` TEXT NULL,
  `competitorResearch` TEXT NULL,
  `trends` TEXT NULL,
  `promotions` TEXT NULL,
  `productPriorities` TEXT NULL,
  `postingFrequency` VARCHAR(120) NULL,
  `budget` DECIMAL(18, 2) NULL,
  `kpis` JSON NULL,
  `status` VARCHAR(20) NOT NULL DEFAULT 'Draft',
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `marketing_plans_clientId_month_projectId_key`(`clientId`, `month`, `projectId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `plan_deliverables` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `planId` INTEGER NOT NULL,
  `contentTypeId` INTEGER NOT NULL,
  `quantity` INTEGER NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `plan_deliverables_planId_contentTypeId_key`(`planId`, `contentTypeId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `content_types` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `key` VARCHAR(40) NOT NULL,
  `name` VARCHAR(80) NOT NULL,
  `defaultHours` DECIMAL(6, 2) NOT NULL DEFAULT 2,
  `active` BOOLEAN NOT NULL DEFAULT true,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `content_types_key_key`(`key`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `campaigns` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `clientId` INTEGER NOT NULL,
  `planId` INTEGER NULL,
  `projectId` INTEGER NULL,
  `name` VARCHAR(190) NOT NULL,
  `objective` TEXT NULL,
  `platforms` JSON NULL,
  `startDate` DATE NULL,
  `endDate` DATE NULL,
  `status` VARCHAR(20) NOT NULL DEFAULT 'Planned',
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `workflows` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `key` VARCHAR(60) NOT NULL,
  `entityType` VARCHAR(40) NOT NULL,
  `name` VARCHAR(120) NOT NULL,
  `isDefault` BOOLEAN NOT NULL DEFAULT false,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `workflows_key_key`(`key`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `workflow_states` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `workflowId` INTEGER NOT NULL,
  `key` VARCHAR(40) NOT NULL,
  `label` VARCHAR(80) NOT NULL,
  `position` INTEGER NOT NULL,
  `category` VARCHAR(20) NOT NULL DEFAULT 'active',
  `isInitial` BOOLEAN NOT NULL DEFAULT false,
  `isTerminal` BOOLEAN NOT NULL DEFAULT false,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `workflow_states_workflowId_key_key`(`workflowId`, `key`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `workflow_transitions` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `workflowId` INTEGER NOT NULL,
  `fromKey` VARCHAR(40) NOT NULL,
  `toKey` VARCHAR(40) NOT NULL,
  `permission` VARCHAR(120) NOT NULL,
  `requiresComment` BOOLEAN NOT NULL DEFAULT false,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `workflow_transitions_workflowId_fromKey_toKey_key`(`workflowId`, `fromKey`, `toKey`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `content_items` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `clientId` INTEGER NOT NULL,
  `campaignId` INTEGER NULL,
  `projectId` INTEGER NULL,
  `planId` INTEGER NULL,
  `contentTypeId` INTEGER NOT NULL,
  `workflowKey` VARCHAR(60) NOT NULL DEFAULT 'social_content',
  `statusKey` VARCHAR(40) NOT NULL DEFAULT 'requested',
  `title` VARCHAR(190) NOT NULL,
  `platforms` JSON NOT NULL,
  `objective` TEXT NULL,
  `brief` TEXT NULL,
  `headline` VARCHAR(255) NULL,
  `caption` TEXT NULL,
  `hashtags` TEXT NULL,
  `callToAction` VARCHAR(190) NULL,
  `internalDeadline` DATETIME(3) NULL,
  `clientDeadline` DATETIME(3) NULL,
  `publishAt` DATETIME(3) NULL,
  `timezone` VARCHAR(64) NOT NULL DEFAULT 'Asia/Colombo',
  `priority` ENUM('LOW', 'NORMAL', 'HIGH', 'URGENT') NOT NULL DEFAULT 'NORMAL',
  `version` INTEGER NOT NULL DEFAULT 1,
  `approvedVersion` INTEGER NULL,
  `approvalHash` CHAR(64) NULL,
  `publishedAt` DATETIME(3) NULL,
  `publishedUrl` VARCHAR(255) NULL,
  `archived` BOOLEAN NOT NULL DEFAULT false,
  `createdById` INTEGER NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  INDEX `content_items_clientId_publishAt_idx`(`clientId`, `publishAt`),
  INDEX `content_items_statusKey_idx`(`statusKey`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `content_assignees` (
  `contentItemId` INTEGER NOT NULL,
  `userId` INTEGER NOT NULL,
  `role` VARCHAR(30) NOT NULL DEFAULT 'designer',
  PRIMARY KEY (`contentItemId`, `userId`, `role`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `content_versions` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `contentItemId` INTEGER NOT NULL,
  `version` INTEGER NOT NULL,
  `headline` VARCHAR(255) NULL,
  `caption` TEXT NULL,
  `hashtags` TEXT NULL,
  `assetFileIds` JSON NULL,
  `note` TEXT NULL,
  `source` VARCHAR(20) NOT NULL DEFAULT 'upload',
  `createdById` INTEGER NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE INDEX `content_versions_contentItemId_version_key`(`contentItemId`, `version`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `research_items` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `clientId` INTEGER NULL,
  `campaignId` INTEGER NULL,
  `kind` VARCHAR(40) NOT NULL,
  `title` VARCHAR(190) NOT NULL,
  `summary` TEXT NULL,
  `findings` LONGTEXT NULL,
  `angles` TEXT NULL,
  `sourceUrls` JSON NULL,
  `validUntil` DATE NULL,
  `status` VARCHAR(20) NOT NULL DEFAULT 'Draft',
  `authorId` INTEGER NOT NULL,
  `approvedById` INTEGER NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `content_research` (
  `contentItemId` INTEGER NOT NULL,
  `researchId` INTEGER NOT NULL,
  PRIMARY KEY (`contentItemId`, `researchId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `prompt_templates` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `key` VARCHAR(60) NOT NULL,
  `name` VARCHAR(120) NOT NULL,
  `purpose` VARCHAR(40) NOT NULL,
  `template` TEXT NOT NULL,
  `version` INTEGER NOT NULL DEFAULT 1,
  `active` BOOLEAN NOT NULL DEFAULT true,
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `prompt_templates_key_key`(`key`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `ai_generations` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `contentItemId` INTEGER NULL,
  `purpose` VARCHAR(40) NOT NULL,
  `provider` VARCHAR(40) NOT NULL,
  `model` VARCHAR(80) NULL,
  `promptKey` VARCHAR(60) NULL,
  `input` JSON NOT NULL,
  `output` LONGTEXT NULL,
  `outputFileIds` JSON NULL,
  `status` VARCHAR(20) NOT NULL DEFAULT 'queued',
  `n8nExecutionId` VARCHAR(120) NULL,
  `callbackToken` CHAR(64) NULL,
  `inputTokens` INTEGER NULL,
  `outputTokens` INTEGER NULL,
  `costUsd` DECIMAL(10, 4) NULL,
  `error` TEXT NULL,
  `attempts` INTEGER NOT NULL DEFAULT 0,
  `createdById` INTEGER NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `ai_generations_callbackToken_key`(`callbackToken`),
  INDEX `ai_generations_contentItemId_idx`(`contentItemId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `social_accounts` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `clientId` INTEGER NOT NULL,
  `platform` VARCHAR(30) NOT NULL,
  `name` VARCHAR(160) NOT NULL,
  `externalId` VARCHAR(120) NULL,
  `tokenCipher` TEXT NULL,
  `tokenExpiresAt` DATETIME(3) NULL,
  `publishMode` VARCHAR(10) NOT NULL DEFAULT 'manual',
  `status` VARCHAR(20) NOT NULL DEFAULT 'Active',
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE INDEX `social_accounts_clientId_platform_externalId_key`(`clientId`, `platform`, `externalId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `publish_jobs` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `contentItemId` INTEGER NOT NULL,
  `socialAccountId` INTEGER NULL,
  `platform` VARCHAR(30) NOT NULL,
  `scheduledAt` DATETIME(3) NOT NULL,
  `status` ENUM('QUEUED', 'PUBLISHING', 'PUBLISHED', 'FAILED', 'MANUAL_PENDING', 'CANCELLED') NOT NULL DEFAULT 'QUEUED',
  `idempotencyKey` CHAR(64) NOT NULL,
  `approvalHash` CHAR(64) NOT NULL,
  `attempts` INTEGER NOT NULL DEFAULT 0,
  `lastError` TEXT NULL,
  `externalPostId` VARCHAR(190) NULL,
  `postUrl` VARCHAR(255) NULL,
  `publishedAt` DATETIME(3) NULL,
  `confirmedById` INTEGER NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `publish_jobs_idempotencyKey_key`(`idempotencyKey`),
  INDEX `publish_jobs_status_scheduledAt_idx`(`status`, `scheduledAt`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `ad_campaigns` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `clientId` INTEGER NOT NULL,
  `campaignId` INTEGER NULL,
  `name` VARCHAR(190) NOT NULL,
  `platform` VARCHAR(30) NOT NULL,
  `objective` VARCHAR(120) NULL,
  `fundingSource` VARCHAR(10) NOT NULL DEFAULT 'client',
  `allocated` DECIMAL(18, 2) NOT NULL DEFAULT 0,
  `month` CHAR(7) NULL,
  `startDate` DATE NULL,
  `endDate` DATE NULL,
  `status` VARCHAR(20) NOT NULL DEFAULT 'Planned',
  `externalId` VARCHAR(120) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `ad_metrics` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `adCampaignId` INTEGER NULL,
  `contentItemId` INTEGER NULL,
  `date` DATE NOT NULL,
  `source` ENUM('MANUAL', 'API', 'ESTIMATED') NOT NULL DEFAULT 'MANUAL',
  `spend` DECIMAL(18, 2) NOT NULL DEFAULT 0,
  `reach` INTEGER NULL,
  `impressions` INTEGER NULL,
  `engagement` INTEGER NULL,
  `clicks` INTEGER NULL,
  `leads` INTEGER NULL,
  `whatsapp` INTEGER NULL,
  `conversions` INTEGER NULL,
  `revenue` DECIMAL(18, 2) NULL,
  `enteredById` INTEGER NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  INDEX `ad_metrics_adCampaignId_date_idx`(`adCampaignId`, `date`),
  INDEX `ad_metrics_contentItemId_date_idx`(`contentItemId`, `date`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `client_reports` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `clientId` INTEGER NOT NULL,
  `month` CHAR(7) NOT NULL,
  `status` VARCHAR(20) NOT NULL DEFAULT 'Draft',
  `snapshot` JSON NOT NULL,
  `recommendations` TEXT NULL,
  `nextStrategy` TEXT NULL,
  `fileId` INTEGER NULL,
  `createdById` INTEGER NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE INDEX `client_reports_clientId_month_key`(`clientId`, `month`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `accounts` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `code` VARCHAR(20) NOT NULL,
  `name` VARCHAR(160) NOT NULL,
  `type` ENUM('ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'EXPENSE') NOT NULL,
  `isBank` BOOLEAN NOT NULL DEFAULT false,
  `active` BOOLEAN NOT NULL DEFAULT true,
  `details` TEXT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `accounts_code_key`(`code`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `financial_periods` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `name` VARCHAR(20) NOT NULL,
  `startDate` DATE NOT NULL,
  `endDate` DATE NOT NULL,
  `status` VARCHAR(10) NOT NULL DEFAULT 'open',
  `closedAt` DATETIME(3) NULL,
  `closedById` INTEGER NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `financial_periods_name_key`(`name`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `journals` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `number` VARCHAR(60) NULL,
  `entryDate` DATE NOT NULL,
  `description` TEXT NOT NULL,
  `reference` VARCHAR(190) NOT NULL DEFAULT '',
  `kind` VARCHAR(30) NOT NULL DEFAULT 'journal',
  `clientId` INTEGER NULL,
  `employeeId` INTEGER NULL,
  `supplierId` INTEGER NULL,
  `sourceType` VARCHAR(40) NULL,
  `sourceId` INTEGER NULL,
  `currency` CHAR(3) NOT NULL DEFAULT 'LKR',
  `originalAmount` DECIMAL(18, 2) NOT NULL,
  `fxRate` DECIMAL(18, 6) NOT NULL DEFAULT 1,
  `createdById` INTEGER NOT NULL,
  `reversalOfId` INTEGER NULL,
  `requestKey` VARCHAR(64) NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE INDEX `journals_number_key`(`number`),
  UNIQUE INDEX `journals_reversalOfId_key`(`reversalOfId`),
  UNIQUE INDEX `journals_requestKey_key`(`requestKey`),
  INDEX `journals_entryDate_idx`(`entryDate`),
  INDEX `journals_kind_idx`(`kind`),
  INDEX `journals_sourceType_sourceId_idx`(`sourceType`, `sourceId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `journal_lines` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `journalId` INTEGER NOT NULL,
  `accountId` INTEGER NOT NULL,
  `debit` DECIMAL(18, 2) NOT NULL DEFAULT 0,
  `credit` DECIMAL(18, 2) NOT NULL DEFAULT 0,
  `projectId` INTEGER NULL,
  `clientId` INTEGER NULL,
  `memo` VARCHAR(255) NULL,
  `reconciled` BOOLEAN NOT NULL DEFAULT false,
  `statementRef` VARCHAR(190) NOT NULL DEFAULT '',
  PRIMARY KEY (`id`),
  INDEX `journal_lines_journalId_idx`(`journalId`),
  INDEX `journal_lines_accountId_idx`(`accountId`),
  INDEX `journal_lines_projectId_idx`(`projectId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `suppliers` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `name` VARCHAR(190) NOT NULL,
  `email` VARCHAR(190) NULL,
  `phone` VARCHAR(40) NULL,
  `tin` VARCHAR(40) NULL,
  `address` TEXT NULL,
  `bankDetails` TEXT NULL,
  `notes` TEXT NULL,
  `archived` BOOLEAN NOT NULL DEFAULT false,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `invoices` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `number` VARCHAR(40) NOT NULL,
  `clientId` INTEGER NOT NULL,
  `projectId` INTEGER NULL,
  `milestoneId` INTEGER NULL,
  `subscriptionId` INTEGER NULL,
  `billingItemId` INTEGER NULL,
  `issueDate` DATE NOT NULL,
  `dueDate` DATE NOT NULL,
  `description` TEXT NOT NULL,
  `currency` CHAR(3) NOT NULL DEFAULT 'LKR',
  `fxRate` DECIMAL(18, 6) NOT NULL DEFAULT 1,
  `originalAmount` DECIMAL(18, 2) NOT NULL,
  `subtotal` DECIMAL(18, 2) NOT NULL,
  `discount` DECIMAL(18, 2) NOT NULL DEFAULT 0,
  `taxAmount` DECIMAL(18, 2) NOT NULL DEFAULT 0,
  `total` DECIMAL(18, 2) NOT NULL,
  `status` ENUM('DRAFT', 'ISSUED', 'PARTIAL', 'PAID', 'VOID', 'PRO_FORMA') NOT NULL DEFAULT 'ISSUED',
  `journalId` INTEGER NULL,
  `voidJournalId` INTEGER NULL,
  `paymentTerms` TEXT NULL,
  `servicePeriod` VARCHAR(190) NULL,
  `projectRef` VARCHAR(120) NULL,
  `details` JSON NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE INDEX `invoices_number_key`(`number`),
  UNIQUE INDEX `invoices_billingItemId_key`(`billingItemId`),
  UNIQUE INDEX `invoices_journalId_key`(`journalId`),
  UNIQUE INDEX `invoices_voidJournalId_key`(`voidJournalId`),
  INDEX `invoices_clientId_idx`(`clientId`),
  INDEX `invoices_projectId_idx`(`projectId`),
  INDEX `invoices_status_dueDate_idx`(`status`, `dueDate`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `invoice_items` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `invoiceId` INTEGER NOT NULL,
  `serviceId` INTEGER NULL,
  `description` VARCHAR(255) NOT NULL,
  `quantity` DECIMAL(12, 3) NOT NULL DEFAULT 1,
  `unitPrice` DECIMAL(18, 2) NOT NULL,
  `discount` DECIMAL(18, 2) NOT NULL DEFAULT 0,
  `taxRate` DECIMAL(5, 2) NOT NULL DEFAULT 0,
  `taxAmount` DECIMAL(18, 2) NOT NULL DEFAULT 0,
  `lineTotal` DECIMAL(18, 2) NOT NULL,
  `accountCode` VARCHAR(20) NULL,
  `kind` VARCHAR(20) NOT NULL DEFAULT 'service',
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `invoice_links` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `invoiceId` INTEGER NOT NULL,
  `tokenHash` CHAR(64) NOT NULL,
  `expiresAt` DATETIME(3) NOT NULL,
  `revoked` BOOLEAN NOT NULL DEFAULT false,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE INDEX `invoice_links_tokenHash_key`(`tokenHash`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `receipts` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `invoiceId` INTEGER NOT NULL,
  `journalId` INTEGER NOT NULL,
  `amount` DECIMAL(18, 2) NOT NULL,
  `receivedDate` DATE NOT NULL,
  `method` VARCHAR(30) NULL,
  `reference` VARCHAR(190) NULL,
  `bankAccountCode` VARCHAR(20) NULL,
  `voidJournalId` INTEGER NULL,
  `submissionId` INTEGER NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE INDEX `receipts_journalId_key`(`journalId`),
  UNIQUE INDEX `receipts_voidJournalId_key`(`voidJournalId`),
  UNIQUE INDEX `receipts_submissionId_key`(`submissionId`),
  INDEX `receipts_invoiceId_idx`(`invoiceId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `payment_submissions` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `invoiceId` INTEGER NOT NULL,
  `amount` DECIMAL(18, 2) NOT NULL,
  `paymentDate` DATE NOT NULL,
  `reference` VARCHAR(190) NOT NULL,
  `payer` VARCHAR(190) NOT NULL,
  `clientEmail` VARCHAR(254) NOT NULL,
  `note` TEXT NULL,
  `status` VARCHAR(20) NOT NULL DEFAULT 'Pending',
  `verifiedAmount` DECIMAL(18, 2) NULL,
  `method` VARCHAR(40) NULL,
  `reviewNote` TEXT NULL,
  `proofFileId` INTEGER NULL,
  `requestKey` VARCHAR(64) NOT NULL,
  `reviewedById` INTEGER NULL,
  `reviewedAt` DATETIME(3) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE INDEX `payment_submissions_requestKey_key`(`requestKey`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `billing_schedules` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `title` VARCHAR(190) NOT NULL,
  `clientId` INTEGER NOT NULL,
  `projectId` INTEGER NULL,
  `subscriptionId` INTEGER NULL,
  `basis` DECIMAL(18, 2) NOT NULL,
  `currency` CHAR(3) NOT NULL DEFAULT 'LKR',
  `reason` TEXT NULL,
  `status` VARCHAR(20) NOT NULL DEFAULT 'Approved',
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  INDEX `billing_schedules_subscriptionId_idx`(`subscriptionId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `ad_budget_entries` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `clientId` INTEGER NOT NULL,
  `subscriptionId` INTEGER NULL,
  `kind` VARCHAR(12) NOT NULL,
  `amount` DECIMAL(18, 2) NOT NULL,
  `charged` DECIMAL(18, 2) NULL,
  `platform` VARCHAR(30) NULL,
  `description` VARCHAR(255) NULL,
  `date` DATE NOT NULL,
  `createdById` INTEGER NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  INDEX `ad_budget_entries_clientId_date_idx`(`clientId`, `date`),
  INDEX `ad_budget_entries_subscriptionId_idx`(`subscriptionId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `billing_schedule_items` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `scheduleId` INTEGER NOT NULL,
  `label` VARCHAR(190) NOT NULL,
  `dueDate` DATE NOT NULL,
  `amount` DECIMAL(18, 2) NOT NULL,
  `position` INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `expenses` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `kind` VARCHAR(20) NOT NULL DEFAULT 'expense',
  `expenseDate` DATE NOT NULL,
  `description` TEXT NOT NULL,
  `accountId` INTEGER NOT NULL,
  `supplierId` INTEGER NULL,
  `projectId` INTEGER NULL,
  `clientId` INTEGER NULL,
  `employeeId` INTEGER NULL,
  `amount` DECIMAL(18, 2) NOT NULL,
  `taxAmount` DECIMAL(18, 2) NOT NULL DEFAULT 0,
  `status` ENUM('PENDING', 'APPROVED', 'REJECTED', 'CHANGES_REQUESTED', 'CANCELLED') NOT NULL DEFAULT 'PENDING',
  `paymentStatus` VARCHAR(10) NOT NULL DEFAULT 'unpaid',
  `isLabour` BOOLEAN NOT NULL DEFAULT false,
  `journalId` INTEGER NULL,
  `paidJournalId` INTEGER NULL,
  `submittedById` INTEGER NULL,
  `requestKey` VARCHAR(64) NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE INDEX `expenses_journalId_key`(`journalId`),
  UNIQUE INDEX `expenses_paidJournalId_key`(`paidJournalId`),
  UNIQUE INDEX `expenses_requestKey_key`(`requestKey`),
  INDEX `expenses_projectId_idx`(`projectId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `cheques` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `bankAccountCode` VARCHAR(20) NOT NULL,
  `number` VARCHAR(30) NOT NULL,
  `payee` VARCHAR(190) NOT NULL,
  `issueDate` DATE NOT NULL,
  `chequeDate` DATE NOT NULL,
  `purpose` VARCHAR(30) NOT NULL,
  `targetType` VARCHAR(30) NULL,
  `targetId` INTEGER NULL,
  `amount` DECIMAL(18, 2) NOT NULL,
  `status` VARCHAR(30) NOT NULL,
  `journalId` INTEGER NULL,
  `data` JSON NULL,
  `requestKey` VARCHAR(64) NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE INDEX `cheques_journalId_key`(`journalId`),
  UNIQUE INDEX `cheques_requestKey_key`(`requestKey`),
  UNIQUE INDEX `cheques_bankAccountCode_number_key`(`bankAccountCode`, `number`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `payslips` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `employeeId` INTEGER NOT NULL,
  `period` CHAR(7) NOT NULL,
  `revision` INTEGER NOT NULL DEFAULT 1,
  `base` DECIMAL(18, 2) NOT NULL,
  `allowances` DECIMAL(18, 2) NOT NULL DEFAULT 0,
  `commission` DECIMAL(18, 2) NOT NULL DEFAULT 0,
  `gross` DECIMAL(18, 2) NOT NULL,
  `epfEarnings` DECIMAL(18, 2) NOT NULL DEFAULT 0,
  `epfEmployee` DECIMAL(18, 2) NOT NULL DEFAULT 0,
  `epfEmployer` DECIMAL(18, 2) NOT NULL DEFAULT 0,
  `etfEmployer` DECIMAL(18, 2) NOT NULL DEFAULT 0,
  `apit` DECIMAL(18, 2) NOT NULL DEFAULT 0,
  `deductions` DECIMAL(18, 2) NOT NULL DEFAULT 0,
  `net` DECIMAL(18, 2) NOT NULL,
  `status` VARCHAR(20) NOT NULL DEFAULT 'Posted',
  `journalId` INTEGER NOT NULL,
  `paidJournalId` INTEGER NULL,
  `voidJournalId` INTEGER NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE INDEX `payslips_journalId_key`(`journalId`),
  UNIQUE INDEX `payslips_paidJournalId_key`(`paidJournalId`),
  UNIQUE INDEX `payslips_voidJournalId_key`(`voidJournalId`),
  UNIQUE INDEX `payslips_employeeId_period_revision_key`(`employeeId`, `period`, `revision`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `team_fees` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `employeeId` INTEGER NOT NULL,
  `projectId` INTEGER NULL,
  `title` VARCHAR(190) NOT NULL,
  `kind` VARCHAR(40) NOT NULL,
  `basisType` VARCHAR(20) NOT NULL DEFAULT 'Fixed',
  `basis` DECIMAL(18, 2) NOT NULL DEFAULT 0,
  `percentage` DECIMAL(7, 4) NOT NULL DEFAULT 0,
  `gross` DECIMAL(18, 2) NOT NULL,
  `expenseAccount` VARCHAR(20) NOT NULL,
  `payableAccount` VARCHAR(20) NOT NULL,
  `period` VARCHAR(20) NULL,
  `feeDate` DATE NULL,
  `notes` TEXT NULL,
  `status` VARCHAR(20) NOT NULL,
  `journalId` INTEGER NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE INDEX `team_fees_journalId_key`(`journalId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `team_payments` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `number` VARCHAR(60) NOT NULL,
  `employeeId` INTEGER NOT NULL,
  `feeId` INTEGER NULL,
  `projectId` INTEGER NULL,
  `kind` VARCHAR(30) NOT NULL,
  `paymentDate` DATE NOT NULL,
  `amount` DECIMAL(18, 2) NOT NULL,
  `clearedAmount` DECIMAL(18, 2) NOT NULL DEFAULT 0,
  `journalId` INTEGER NOT NULL,
  `voidJournalId` INTEGER NULL,
  `replacesId` INTEGER NULL,
  `method` VARCHAR(30) NULL,
  `reference` VARCHAR(190) NULL,
  `data` JSON NULL,
  `requestKey` VARCHAR(64) NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE INDEX `team_payments_number_key`(`number`),
  UNIQUE INDEX `team_payments_journalId_key`(`journalId`),
  UNIQUE INDEX `team_payments_voidJournalId_key`(`voidJournalId`),
  UNIQUE INDEX `team_payments_requestKey_key`(`requestKey`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `team_payment_allocations` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `advanceId` INTEGER NOT NULL,
  `paymentId` INTEGER NOT NULL,
  `amount` DECIMAL(18, 2) NOT NULL,
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `commission_agreements` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `employeeId` INTEGER NOT NULL,
  `projectId` INTEGER NULL,
  `billingScheduleId` INTEGER NULL,
  `title` VARCHAR(190) NOT NULL,
  `purpose` VARCHAR(60) NOT NULL,
  `basis` DECIMAL(18, 2) NOT NULL,
  `rateBp` INTEGER NOT NULL,
  `eligibleReceiptsBp` INTEGER NOT NULL DEFAULT 10000,
  `rule` VARCHAR(60) NULL,
  `steps` JSON NULL,
  `coverage` VARCHAR(30) NULL,
  `settlement` VARCHAR(60) NULL,
  `effectiveDate` DATE NULL,
  `notes` TEXT NULL,
  `status` VARCHAR(20) NOT NULL DEFAULT 'Draft',
  `approvedById` INTEGER NULL,
  `approvedAt` DATETIME(3) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `chat_threads` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `kind` VARCHAR(12) NOT NULL,
  `title` VARCHAR(160) NOT NULL,
  `directKey` VARCHAR(80) NULL,
  `departmentId` INTEGER NULL,
  `projectId` INTEGER NULL,
  `clientId` INTEGER NULL,
  `createdById` INTEGER NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `chat_threads_directKey_key`(`directKey`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `chat_members` (
  `threadId` INTEGER NOT NULL,
  `userId` INTEGER NOT NULL,
  `lastReadId` INTEGER NOT NULL DEFAULT 0,
  `role` VARCHAR(10) NOT NULL DEFAULT 'member',
  `joinedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`threadId`, `userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `chat_messages` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `threadId` INTEGER NOT NULL,
  `userId` INTEGER NOT NULL,
  `body` TEXT NOT NULL,
  `replyToId` INTEGER NULL,
  `taskId` INTEGER NULL,
  `mentions` JSON NULL,
  `fileIds` JSON NULL,
  `editedAt` DATETIME(3) NULL,
  `deletedAt` DATETIME(3) NULL,
  `requestKey` VARCHAR(64) NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  UNIQUE INDEX `chat_messages_requestKey_key`(`requestKey`),
  INDEX `chat_messages_threadId_id_idx`(`threadId`, `id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `chat_message_hidden` (
  `messageId` INTEGER NOT NULL,
  `userId` INTEGER NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`messageId`, `userId`),
  INDEX `chat_message_hidden_userId_idx`(`userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `chat_reactions` (
  `messageId` INTEGER NOT NULL,
  `userId` INTEGER NOT NULL,
  `emoji` VARCHAR(20) NOT NULL,
  PRIMARY KEY (`messageId`, `userId`, `emoji`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `sales_campaigns` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `code` VARCHAR(40) NOT NULL,
  `name` VARCHAR(190) NOT NULL,
  `kind` VARCHAR(20) NOT NULL DEFAULT 'industry',
  `status` VARCHAR(20) NOT NULL DEFAULT 'Draft',
  `color` VARCHAR(9) NULL,
  `startDate` DATE NULL,
  `endDate` DATE NULL,
  `industries` JSON NULL,
  `services` JSON NULL,
  `channels` JSON NULL,
  `objective` TEXT NULL,
  `offer` TEXT NULL,
  `targetLeads` INTEGER NULL,
  `targetConversions` INTEGER NULL,
  `budget` DECIMAL(18, 2) NULL,
  `trialCapacity` INTEGER NULL,
  `settings` JSON NULL,
  `ownerId` INTEGER NULL,
  `notes` TEXT NULL,
  `locked` BOOLEAN NOT NULL DEFAULT false,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `sales_campaigns_code_key`(`code`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `campaign_access` (
  `campaignId` INTEGER NOT NULL,
  `userId` INTEGER NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`campaignId`, `userId`),
  INDEX `campaign_access_userId_idx`(`userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `campaign_proposals` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `campaignId` INTEGER NOT NULL,
  `title` VARCHAR(190) NOT NULL,
  `description` TEXT NULL,
  `packageId` INTEGER NULL,
  `position` INTEGER NOT NULL DEFAULT 0,
  `createdById` INTEGER NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  INDEX `campaign_proposals_campaignId_idx`(`campaignId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `campaign_packages` (
  `campaignId` INTEGER NOT NULL,
  `packageId` INTEGER NOT NULL,
  `offerGroup` VARCHAR(4) NULL,
  `position` INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (`campaignId`, `packageId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `trial_enrollments` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `referenceNo` VARCHAR(40) NOT NULL,
  `campaignId` INTEGER NOT NULL,
  `leadId` INTEGER NOT NULL,
  `clientId` INTEGER NULL,
  `projectId` INTEGER NULL,
  `status` VARCHAR(40) NOT NULL DEFAULT 'Pending start',
  `salesOwnerId` INTEGER NULL,
  `marketingOwnerId` INTEGER NULL,
  `producerId` INTEGER NULL,
  `financeReviewerId` INTEGER NULL,
  `agreementRef` VARCHAR(120) NULL,
  `agreementVersion` VARCHAR(40) NULL,
  `agreementSignedAt` DATE NULL,
  `paidCurrency` CHAR(3) NULL,
  `paidAmount` DECIMAL(18, 2) NULL,
  `fxRate` DECIMAL(18, 6) NULL,
  `verifiedUsd` DECIMAL(18, 2) NULL,
  `paymentRef` VARCHAR(120) NULL,
  `paymentDate` DATE NULL,
  `paymentStatus` VARCHAR(20) NOT NULL DEFAULT 'Not received',
  `paymentNotes` TEXT NULL,
  `paymentVerifiedAt` DATETIME(3) NULL,
  `paymentVerifiedById` INTEGER NULL,
  `accountOwnership` VARCHAR(20) NULL,
  `pageIds` TEXT NULL,
  `accessStatus` VARCHAR(60) NULL,
  `assetsReady` BOOLEAN NOT NULL DEFAULT false,
  `capacityOverride` BOOLEAN NOT NULL DEFAULT false,
  `capacityOverrideReason` TEXT NULL,
  `startDate` DATE NULL,
  `decisionDeadline` DATE NULL,
  `activatedAt` DATETIME(3) NULL,
  `activatedById` INTEGER NULL,
  `deliverables` JSON NULL,
  `adSpendUsd` DECIMAL(18, 2) NULL,
  `adReconciledAt` DATETIME(3) NULL,
  `interestLevel` VARCHAR(20) NULL,
  `preferredPackageId` INTEGER NULL,
  `responseNotes` TEXT NULL,
  `conversionPackageId` INTEGER NULL,
  `conversionGroup` VARCHAR(4) NULL,
  `conversionFee` DECIMAL(18, 2) NULL,
  `conversionAdBudget` DECIMAL(18, 2) NULL,
  `conversionStartDate` DATE NULL,
  `conversionScope` TEXT NULL,
  `conversionRef` VARCHAR(120) NULL,
  `conversionInvoiceId` INTEGER NULL,
  `conversionRequestedAt` DATETIME(3) NULL,
  `convertedAt` DATETIME(3) NULL,
  `paidProjectId` INTEGER NULL,
  `fallbackSentAt` DATETIME(3) NULL,
  `closureRequestedAt` DATETIME(3) NULL,
  `closureReason` VARCHAR(40) NULL,
  `closureNotes` TEXT NULL,
  `accountAction` TEXT NULL,
  `finalNoticeAt` DATETIME(3) NULL,
  `closedAt` DATETIME(3) NULL,
  `closureApprovedById` INTEGER NULL,
  `createdById` INTEGER NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `trial_enrollments_referenceNo_key`(`referenceNo`),
  UNIQUE INDEX `trial_enrollments_leadId_key`(`leadId`),
  INDEX `trial_enrollments_campaignId_status_idx`(`campaignId`, `status`),
  INDEX `trial_enrollments_salesOwnerId_idx`(`salesOwnerId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `trial_milestones` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `trialId` INTEGER NOT NULL,
  `key` VARCHAR(40) NOT NULL,
  `label` VARCHAR(190) NOT NULL,
  `owner` VARCHAR(20) NOT NULL DEFAULT 'sales',
  `dueDate` DATE NOT NULL,
  `status` VARCHAR(20) NOT NULL DEFAULT 'Pending',
  `template` VARCHAR(120) NULL,
  `isReport` BOOLEAN NOT NULL DEFAULT false,
  `description` TEXT NULL,
  `evidence` TEXT NULL,
  `data` JSON NULL,
  `completedAt` DATETIME(3) NULL,
  `completedById` INTEGER NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `trial_milestones_trialId_key_key`(`trialId`, `key`),
  INDEX `trial_milestones_dueDate_status_idx`(`dueDate`, `status`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `training_programs` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `title` VARCHAR(190) NOT NULL,
  `description` TEXT NULL,
  `audience` VARCHAR(20) NOT NULL DEFAULT 'all',
  `durationDays` INTEGER NOT NULL DEFAULT 5,
  `passMark` INTEGER NOT NULL DEFAULT 80,
  `status` VARCHAR(20) NOT NULL DEFAULT 'Active',
  `seedKey` VARCHAR(60) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `training_programs_seedKey_key`(`seedKey`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `training_modules` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `programId` INTEGER NOT NULL,
  `day` INTEGER NOT NULL,
  `position` INTEGER NOT NULL DEFAULT 1,
  `title` VARCHAR(190) NOT NULL,
  `track` VARCHAR(20) NOT NULL DEFAULT 'all',
  `minutes` INTEGER NOT NULL DEFAULT 20,
  `content` LONGTEXT NULL,
  `script` LONGTEXT NULL,
  `videoUrl` VARCHAR(255) NULL,
  `quiz` JSON NULL,
  `practical` TEXT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  INDEX `training_modules_programId_day_position_idx`(`programId`, `day`, `position`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `training_enrollments` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `programId` INTEGER NOT NULL,
  `userId` INTEGER NOT NULL,
  `track` VARCHAR(20) NOT NULL DEFAULT 'inbound',
  `status` VARCHAR(20) NOT NULL DEFAULT 'Assigned',
  `startDate` DATE NOT NULL,
  `dueDate` DATE NOT NULL,
  `score` INTEGER NULL,
  `assignedById` INTEGER NULL,
  `submittedAt` DATETIME(3) NULL,
  `completedAt` DATETIME(3) NULL,
  `reviewedById` INTEGER NULL,
  `reviewedAt` DATETIME(3) NULL,
  `reviewNotes` TEXT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `training_enrollments_programId_userId_key`(`programId`, `userId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `training_progress` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `enrollmentId` INTEGER NOT NULL,
  `moduleId` INTEGER NOT NULL,
  `attempts` INTEGER NOT NULL DEFAULT 0,
  `quizScore` INTEGER NULL,
  `answers` JSON NULL,
  `practicalResponse` TEXT NULL,
  `completedAt` DATETIME(3) NULL,
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `training_progress_enrollmentId_moduleId_key`(`enrollmentId`, `moduleId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `lead_research` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `referenceNo` VARCHAR(40) NOT NULL,
  `researcherId` INTEGER NOT NULL,
  `status` VARCHAR(30) NOT NULL DEFAULT 'Draft',
  `campaignId` INTEGER NULL,
  `companyName` VARCHAR(190) NOT NULL,
  `industry` VARCHAR(120) NULL,
  `businessType` VARCHAR(120) NULL,
  `address` TEXT NULL,
  `contactPerson` VARCHAR(190) NULL,
  `designation` VARCHAR(120) NULL,
  `phone` VARCHAR(60) NULL,
  `whatsapp` VARCHAR(60) NULL,
  `email` VARCHAR(190) NULL,
  `website` VARCHAR(500) NULL,
  `facebook` VARCHAR(500) NULL,
  `instagram` VARCHAR(500) NULL,
  `linkedin` VARCHAR(500) NULL,
  `description` TEXT NULL,
  `digitalPresence` TEXT NULL,
  `problems` TEXT NULL,
  `opportunities` TEXT NULL,
  `competitors` TEXT NULL,
  `findings` TEXT NULL,
  `services` JSON NULL,
  `priority` VARCHAR(10) NOT NULL DEFAULT 'Medium',
  `recommendedMethod` VARCHAR(20) NULL,
  `methodReason` TEXT NULL,
  `submittedAt` DATETIME(3) NULL,
  `reviewedById` INTEGER NULL,
  `reviewedAt` DATETIME(3) NULL,
  `reviewNotes` TEXT NULL,
  `approvedById` INTEGER NULL,
  `approvedAt` DATETIME(3) NULL,
  `approvalRemarks` TEXT NULL,
  `finalMethod` VARCHAR(20) NULL,
  `assignedToId` INTEGER NULL,
  `initialProbability` INTEGER NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  `city` VARCHAR(120) NULL,
  `district` VARCHAR(60) NULL,
  `profileUrls` JSON NULL,
  `opportunityFlags` JSON NULL,
  `researchNotes` TEXT NULL,
  `sourcePlatform` VARCHAR(40) NULL,
  `sourceUrls` JSON NULL,
  `validAt` DATETIME(3) NULL,
  `legacy` BOOLEAN NOT NULL DEFAULT false,
  `legacyStatus` VARCHAR(30) NULL,
  `nameKey` VARCHAR(190) NULL,
  `phoneKey` VARCHAR(12) NULL,
  `whatsappKey` VARCHAR(12) NULL,
  `emailKey` VARCHAR(190) NULL,
  `domainKey` VARCHAR(190) NULL,
  `urlKeys` TEXT NULL,
  `duplicateReason` TEXT NULL,
  `duplicateById` INTEGER NULL,
  `linkedLeadId` INTEGER NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `lead_research_referenceNo_key`(`referenceNo`),
  INDEX `lead_research_researcherId_status_idx`(`researcherId`, `status`),
  INDEX `lead_research_status_submittedAt_idx`(`status`, `submittedAt`),
  INDEX `lead_research_researcherId_validAt_idx`(`researcherId`, `validAt`),
  INDEX `lead_research_validAt_idx`(`validAt`),
  INDEX `lead_research_phoneKey_idx`(`phoneKey`),
  INDEX `lead_research_whatsappKey_idx`(`whatsappKey`),
  INDEX `lead_research_emailKey_idx`(`emailKey`),
  INDEX `lead_research_domainKey_idx`(`domainKey`),
  INDEX `lead_research_nameKey_idx`(`nameKey`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `research_documents` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `title` VARCHAR(190) NOT NULL,
  `category` VARCHAR(40) NULL,
  `notes` TEXT NULL,
  `uploadedById` INTEGER NOT NULL,
  `assignedToId` INTEGER NULL,
  `viewedAt` DATETIME(3) NULL,
  `deletedAt` DATETIME(3) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  INDEX `research_documents_assignedToId_deletedAt_idx`(`assignedToId`, `deletedAt`),
  INDEX `research_documents_uploadedById_deletedAt_idx`(`uploadedById`, `deletedAt`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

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
  PRIMARY KEY (`id`),
  INDEX `lead_communications_leadId_method_status_idx`(`leadId`, `method`, `status`),
  INDEX `lead_communications_researchId_method_status_idx`(`researchId`, `method`, `status`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `lead_email_activities` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `researchId` INTEGER NULL,
  `leadId` INTEGER NULL,
  `userId` INTEGER NULL,
  `recipient` VARCHAR(190) NULL,
  `subject` VARCHAR(255) NOT NULL,
  `content` TEXT NULL,
  `sentAt` DATETIME(3) NOT NULL,
  `replyStatus` VARCHAR(30) NOT NULL DEFAULT 'Awaiting Response',
  `replyContent` TEXT NULL,
  `replyAt` DATETIME(3) NULL,
  `outcome` VARCHAR(40) NULL,
  `followUpDate` DATE NULL,
  `remarks` TEXT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  INDEX `lead_email_activities_researchId_sentAt_idx`(`researchId`, `sentAt`),
  INDEX `lead_email_activities_leadId_sentAt_idx`(`leadId`, `sentAt`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `lead_probability_changes` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `leadId` INTEGER NOT NULL,
  `fromPct` INTEGER NULL,
  `toPct` INTEGER NOT NULL,
  `reason` TEXT NOT NULL,
  `userId` INTEGER NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`),
  INDEX `lead_probability_changes_leadId_createdAt_idx`(`leadId`, `createdAt`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `lead_qualifications` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `leadId` INTEGER NOT NULL,
  `data` JSON NOT NULL,
  `completedAt` DATETIME(3) NULL,
  `completedById` INTEGER NULL,
  `updatedById` INTEGER NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE INDEX `lead_qualifications_leadId_key`(`leadId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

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
  PRIMARY KEY (`id`),
  UNIQUE INDEX `lead_contact_events_leadId_key`(`leadId`),
  INDEX `lead_contact_events_userId_contactedAt_idx`(`userId`, `contactedAt`),
  INDEX `lead_contact_events_contactedAt_idx`(`contactedAt`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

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
  PRIMARY KEY (`id`),
  UNIQUE INDEX `lead_win_events_leadId_key`(`leadId`),
  INDEX `lead_win_events_userId_wonAt_idx`(`userId`, `wonAt`),
  INDEX `lead_win_events_wonAt_idx`(`wonAt`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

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
  PRIMARY KEY (`id`),
  INDEX `lead_lost_events_ownerId_lostAt_idx`(`ownerId`, `lostAt`),
  INDEX `lead_lost_events_lostAt_idx`(`lostAt`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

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
  PRIMARY KEY (`id`),
  INDEX `lead_stage_history_leadId_enteredAt_idx`(`leadId`, `enteredAt`),
  INDEX `lead_stage_history_toKey_enteredAt_idx`(`toKey`, `enteredAt`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `lead_assignments` (
  `id` INTEGER NOT NULL AUTO_INCREMENT,
  `leadId` INTEGER NOT NULL,
  `fromUserId` INTEGER NULL,
  `toUserId` INTEGER NULL,
  `byUserId` INTEGER NULL,
  `bulk` BOOLEAN NOT NULL DEFAULT false,
  `reason` TEXT NULL,
  `assignedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`),
  INDEX `lead_assignments_leadId_assignedAt_idx`(`leadId`, `assignedAt`),
  INDEX `lead_assignments_toUserId_assignedAt_idx`(`toUserId`, `assignedAt`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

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
  PRIMARY KEY (`id`),
  INDEX `lead_follow_ups_leadId_status_idx`(`leadId`, `status`),
  INDEX `lead_follow_ups_userId_dueAt_idx`(`userId`, `dueAt`),
  INDEX `lead_follow_ups_status_dueAt_idx`(`status`, `dueAt`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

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
  PRIMARY KEY (`id`),
  INDEX `sales_target_settings_type_userId_effectiveFrom_idx`(`type`, `userId`, `effectiveFrom`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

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
  PRIMARY KEY (`id`),
  UNIQUE INDEX `sales_plans_userId_periodType_periodStart_key`(`userId`, `periodType`, `periodStart`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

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
  PRIMARY KEY (`id`),
  UNIQUE INDEX `research_recaps_userId_month_key`(`userId`, `month`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- Foreign keys
ALTER TABLE `role_permissions` ADD CONSTRAINT `role_permissions_roleId_fkey` FOREIGN KEY (`roleId`) REFERENCES `roles`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `users` ADD CONSTRAINT `users_roleId_fkey` FOREIGN KEY (`roleId`) REFERENCES `roles`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `users` ADD CONSTRAINT `users_managerId_fkey` FOREIGN KEY (`managerId`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `users` ADD CONSTRAINT `users_clientId_fkey` FOREIGN KEY (`clientId`) REFERENCES `clients`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `refresh_tokens` ADD CONSTRAINT `refresh_tokens_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `password_reset_tokens` ADD CONSTRAINT `password_reset_tokens_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `user_preferences` ADD CONSTRAINT `user_preferences_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `dashboard_widgets` ADD CONSTRAINT `dashboard_widgets_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `audit_logs` ADD CONSTRAINT `audit_logs_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `files` ADD CONSTRAINT `files_uploadedById_fkey` FOREIGN KEY (`uploadedById`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `files` ADD CONSTRAINT `files_folderId_fkey` FOREIGN KEY (`folderId`) REFERENCES `folders`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `folders` ADD CONSTRAINT `folders_parentId_fkey` FOREIGN KEY (`parentId`) REFERENCES `folders`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `notifications` ADD CONSTRAINT `notifications_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `notification_preferences` ADD CONSTRAINT `notification_preferences_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `comments` ADD CONSTRAINT `comments_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `activities` ADD CONSTRAINT `activities_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `departments` ADD CONSTRAINT `departments_headId_fkey` FOREIGN KEY (`headId`) REFERENCES `employees`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `departments` ADD CONSTRAINT `departments_parentId_fkey` FOREIGN KEY (`parentId`) REFERENCES `departments`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `employees` ADD CONSTRAINT `employees_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `employees` ADD CONSTRAINT `employees_departmentId_fkey` FOREIGN KEY (`departmentId`) REFERENCES `departments`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `employees` ADD CONSTRAINT `employees_reportsToId_fkey` FOREIGN KEY (`reportsToId`) REFERENCES `employees`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `employee_private` ADD CONSTRAINT `employee_private_employeeId_fkey` FOREIGN KEY (`employeeId`) REFERENCES `employees`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `employee_checklist_items` ADD CONSTRAINT `employee_checklist_items_employeeId_fkey` FOREIGN KEY (`employeeId`) REFERENCES `employees`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `work_schedules` ADD CONSTRAINT `work_schedules_employeeId_fkey` FOREIGN KEY (`employeeId`) REFERENCES `employees`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `leave_requests` ADD CONSTRAINT `leave_requests_employeeId_fkey` FOREIGN KEY (`employeeId`) REFERENCES `employees`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `leave_requests` ADD CONSTRAINT `leave_requests_leaveTypeId_fkey` FOREIGN KEY (`leaveTypeId`) REFERENCES `leave_types`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `employee_reviews` ADD CONSTRAINT `employee_reviews_employeeId_fkey` FOREIGN KEY (`employeeId`) REFERENCES `employees`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `course_assignments` ADD CONSTRAINT `course_assignments_courseId_fkey` FOREIGN KEY (`courseId`) REFERENCES `courses`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `course_assignments` ADD CONSTRAINT `course_assignments_employeeId_fkey` FOREIGN KEY (`employeeId`) REFERENCES `employees`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `attendance_records` ADD CONSTRAINT `attendance_records_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `attendance_breaks` ADD CONSTRAINT `attendance_breaks_attendanceId_fkey` FOREIGN KEY (`attendanceId`) REFERENCES `attendance_records`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `time_entries` ADD CONSTRAINT `time_entries_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `time_entries` ADD CONSTRAINT `time_entries_departmentId_fkey` FOREIGN KEY (`departmentId`) REFERENCES `departments`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `time_entries` ADD CONSTRAINT `time_entries_clientId_fkey` FOREIGN KEY (`clientId`) REFERENCES `clients`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `time_entries` ADD CONSTRAINT `time_entries_projectId_fkey` FOREIGN KEY (`projectId`) REFERENCES `projects`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `time_entries` ADD CONSTRAINT `time_entries_taskId_fkey` FOREIGN KEY (`taskId`) REFERENCES `tasks`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `time_entries` ADD CONSTRAINT `time_entries_campaignId_fkey` FOREIGN KEY (`campaignId`) REFERENCES `campaigns`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `time_entries` ADD CONSTRAINT `time_entries_contentItemId_fkey` FOREIGN KEY (`contentItemId`) REFERENCES `content_items`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `time_entries` ADD CONSTRAINT `time_entries_serviceCategoryId_fkey` FOREIGN KEY (`serviceCategoryId`) REFERENCES `service_categories`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `time_entries` ADD CONSTRAINT `time_entries_timesheetId_fkey` FOREIGN KEY (`timesheetId`) REFERENCES `timesheets`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `time_segments` ADD CONSTRAINT `time_segments_timeEntryId_fkey` FOREIGN KEY (`timeEntryId`) REFERENCES `time_entries`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `timesheets` ADD CONSTRAINT `timesheets_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `timesheets` ADD CONSTRAINT `timesheets_reviewedById_fkey` FOREIGN KEY (`reviewedById`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `time_corrections` ADD CONSTRAINT `time_corrections_timeEntryId_fkey` FOREIGN KEY (`timeEntryId`) REFERENCES `time_entries`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `time_corrections` ADD CONSTRAINT `time_corrections_requestedById_fkey` FOREIGN KEY (`requestedById`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `labour_rates` ADD CONSTRAINT `labour_rates_employeeId_fkey` FOREIGN KEY (`employeeId`) REFERENCES `employees`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `clients` ADD CONSTRAINT `clients_industryId_fkey` FOREIGN KEY (`industryId`) REFERENCES `industries`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `clients` ADD CONSTRAINT `clients_accountManagerId_fkey` FOREIGN KEY (`accountManagerId`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `clients` ADD CONSTRAINT `clients_sourceLeadId_fkey` FOREIGN KEY (`sourceLeadId`) REFERENCES `leads`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `client_contacts` ADD CONSTRAINT `client_contacts_clientId_fkey` FOREIGN KEY (`clientId`) REFERENCES `clients`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `client_social_profiles` ADD CONSTRAINT `client_social_profiles_clientId_fkey` FOREIGN KEY (`clientId`) REFERENCES `clients`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `leads` ADD CONSTRAINT `leads_campaignId_fkey` FOREIGN KEY (`campaignId`) REFERENCES `sales_campaigns`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `leads` ADD CONSTRAINT `leads_researchId_fkey` FOREIGN KEY (`researchId`) REFERENCES `lead_research`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `leads` ADD CONSTRAINT `leads_industryId_fkey` FOREIGN KEY (`industryId`) REFERENCES `industries`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `leads` ADD CONSTRAINT `leads_packageId_fkey` FOREIGN KEY (`packageId`) REFERENCES `service_packages`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `leads` ADD CONSTRAINT `leads_stageId_fkey` FOREIGN KEY (`stageId`) REFERENCES `pipeline_stages`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `leads` ADD CONSTRAINT `leads_ownerId_fkey` FOREIGN KEY (`ownerId`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `leads` ADD CONSTRAINT `leads_clientId_fkey` FOREIGN KEY (`clientId`) REFERENCES `clients`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `quotations` ADD CONSTRAINT `quotations_leadId_fkey` FOREIGN KEY (`leadId`) REFERENCES `leads`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `quotations` ADD CONSTRAINT `quotations_clientId_fkey` FOREIGN KEY (`clientId`) REFERENCES `clients`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `quotations` ADD CONSTRAINT `quotations_packageId_fkey` FOREIGN KEY (`packageId`) REFERENCES `service_packages`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `quotation_items` ADD CONSTRAINT `quotation_items_quotationId_fkey` FOREIGN KEY (`quotationId`) REFERENCES `quotations`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `quotation_items` ADD CONSTRAINT `quotation_items_serviceId_fkey` FOREIGN KEY (`serviceId`) REFERENCES `services`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `proposals` ADD CONSTRAINT `proposals_leadId_fkey` FOREIGN KEY (`leadId`) REFERENCES `leads`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `proposals` ADD CONSTRAINT `proposals_clientId_fkey` FOREIGN KEY (`clientId`) REFERENCES `clients`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `proposals` ADD CONSTRAINT `proposals_packageId_fkey` FOREIGN KEY (`packageId`) REFERENCES `service_packages`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `contracts` ADD CONSTRAINT `contracts_clientId_fkey` FOREIGN KEY (`clientId`) REFERENCES `clients`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `contracts` ADD CONSTRAINT `contracts_projectId_fkey` FOREIGN KEY (`projectId`) REFERENCES `projects`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `sales_deals` ADD CONSTRAINT `sales_deals_leadId_fkey` FOREIGN KEY (`leadId`) REFERENCES `leads`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `sales_deals` ADD CONSTRAINT `sales_deals_clientId_fkey` FOREIGN KEY (`clientId`) REFERENCES `clients`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `sales_deals` ADD CONSTRAINT `sales_deals_projectId_fkey` FOREIGN KEY (`projectId`) REFERENCES `projects`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `sales_calls` ADD CONSTRAINT `sales_calls_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `sales_calls` ADD CONSTRAINT `sales_calls_leadId_fkey` FOREIGN KEY (`leadId`) REFERENCES `leads`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `target_kpis` ADD CONSTRAINT `target_kpis_categoryId_fkey` FOREIGN KEY (`categoryId`) REFERENCES `target_categories`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `target_team_members` ADD CONSTRAINT `target_team_members_teamId_fkey` FOREIGN KEY (`teamId`) REFERENCES `target_teams`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `targets` ADD CONSTRAINT `targets_kpiId_fkey` FOREIGN KEY (`kpiId`) REFERENCES `target_kpis`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `targets` ADD CONSTRAINT `targets_teamId_fkey` FOREIGN KEY (`teamId`) REFERENCES `target_teams`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `targets` ADD CONSTRAINT `targets_parentId_fkey` FOREIGN KEY (`parentId`) REFERENCES `targets`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `target_entries` ADD CONSTRAINT `target_entries_targetId_fkey` FOREIGN KEY (`targetId`) REFERENCES `targets`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `library_items` ADD CONSTRAINT `library_items_industryId_fkey` FOREIGN KEY (`industryId`) REFERENCES `industries`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `demos` ADD CONSTRAINT `demos_industryId_fkey` FOREIGN KEY (`industryId`) REFERENCES `industries`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `meetings` ADD CONSTRAINT `meetings_clientId_fkey` FOREIGN KEY (`clientId`) REFERENCES `clients`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `meetings` ADD CONSTRAINT `meetings_leadId_fkey` FOREIGN KEY (`leadId`) REFERENCES `leads`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `meetings` ADD CONSTRAINT `meetings_projectId_fkey` FOREIGN KEY (`projectId`) REFERENCES `projects`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `meetings` ADD CONSTRAINT `meetings_organizerId_fkey` FOREIGN KEY (`organizerId`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `meeting_attendees` ADD CONSTRAINT `meeting_attendees_meetingId_fkey` FOREIGN KEY (`meetingId`) REFERENCES `meetings`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `meeting_attendees` ADD CONSTRAINT `meeting_attendees_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `services` ADD CONSTRAINT `services_categoryId_fkey` FOREIGN KEY (`categoryId`) REFERENCES `service_categories`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `services` ADD CONSTRAINT `services_industryId_fkey` FOREIGN KEY (`industryId`) REFERENCES `industries`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `services` ADD CONSTRAINT `services_taxRateId_fkey` FOREIGN KEY (`taxRateId`) REFERENCES `tax_rates`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `services` ADD CONSTRAINT `services_templateId_fkey` FOREIGN KEY (`templateId`) REFERENCES `project_templates`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `service_packages` ADD CONSTRAINT `service_packages_clientId_fkey` FOREIGN KEY (`clientId`) REFERENCES `clients`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `service_packages` ADD CONSTRAINT `service_packages_industryId_fkey` FOREIGN KEY (`industryId`) REFERENCES `industries`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `service_package_items` ADD CONSTRAINT `service_package_items_packageId_fkey` FOREIGN KEY (`packageId`) REFERENCES `service_packages`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `service_package_items` ADD CONSTRAINT `service_package_items_serviceId_fkey` FOREIGN KEY (`serviceId`) REFERENCES `services`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `client_subscriptions` ADD CONSTRAINT `client_subscriptions_clientId_fkey` FOREIGN KEY (`clientId`) REFERENCES `clients`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `client_subscriptions` ADD CONSTRAINT `client_subscriptions_packageId_fkey` FOREIGN KEY (`packageId`) REFERENCES `service_packages`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `project_templates` ADD CONSTRAINT `project_templates_serviceCategoryId_fkey` FOREIGN KEY (`serviceCategoryId`) REFERENCES `service_categories`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `project_template_tasks` ADD CONSTRAINT `project_template_tasks_templateId_fkey` FOREIGN KEY (`templateId`) REFERENCES `project_templates`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `projects` ADD CONSTRAINT `projects_clientId_fkey` FOREIGN KEY (`clientId`) REFERENCES `clients`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `projects` ADD CONSTRAINT `projects_managerId_fkey` FOREIGN KEY (`managerId`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `projects` ADD CONSTRAINT `projects_departmentId_fkey` FOREIGN KEY (`departmentId`) REFERENCES `departments`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `projects` ADD CONSTRAINT `projects_packageId_fkey` FOREIGN KEY (`packageId`) REFERENCES `service_packages`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `projects` ADD CONSTRAINT `projects_subscriptionId_fkey` FOREIGN KEY (`subscriptionId`) REFERENCES `client_subscriptions`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `projects` ADD CONSTRAINT `projects_proposalId_fkey` FOREIGN KEY (`proposalId`) REFERENCES `proposals`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `project_members` ADD CONSTRAINT `project_members_projectId_fkey` FOREIGN KEY (`projectId`) REFERENCES `projects`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `project_members` ADD CONSTRAINT `project_members_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `milestones` ADD CONSTRAINT `milestones_projectId_fkey` FOREIGN KEY (`projectId`) REFERENCES `projects`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `milestones` ADD CONSTRAINT `milestones_dependsOnId_fkey` FOREIGN KEY (`dependsOnId`) REFERENCES `milestones`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `tasks` ADD CONSTRAINT `tasks_projectId_fkey` FOREIGN KEY (`projectId`) REFERENCES `projects`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `tasks` ADD CONSTRAINT `tasks_parentId_fkey` FOREIGN KEY (`parentId`) REFERENCES `tasks`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `tasks` ADD CONSTRAINT `tasks_milestoneId_fkey` FOREIGN KEY (`milestoneId`) REFERENCES `milestones`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `tasks` ADD CONSTRAINT `tasks_contentItemId_fkey` FOREIGN KEY (`contentItemId`) REFERENCES `content_items`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `tasks` ADD CONSTRAINT `tasks_createdById_fkey` FOREIGN KEY (`createdById`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `task_assignees` ADD CONSTRAINT `task_assignees_taskId_fkey` FOREIGN KEY (`taskId`) REFERENCES `tasks`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `task_assignees` ADD CONSTRAINT `task_assignees_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `task_dependencies` ADD CONSTRAINT `task_dependencies_taskId_fkey` FOREIGN KEY (`taskId`) REFERENCES `tasks`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `task_dependencies` ADD CONSTRAINT `task_dependencies_dependsOnId_fkey` FOREIGN KEY (`dependsOnId`) REFERENCES `tasks`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `project_risks` ADD CONSTRAINT `project_risks_projectId_fkey` FOREIGN KEY (`projectId`) REFERENCES `projects`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `change_requests` ADD CONSTRAINT `change_requests_projectId_fkey` FOREIGN KEY (`projectId`) REFERENCES `projects`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `project_checklist_items` ADD CONSTRAINT `project_checklist_items_projectId_fkey` FOREIGN KEY (`projectId`) REFERENCES `projects`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `approval_policy_stages` ADD CONSTRAINT `approval_policy_stages_policyId_fkey` FOREIGN KEY (`policyId`) REFERENCES `approval_policies`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `approval_requests` ADD CONSTRAINT `approval_requests_requestedById_fkey` FOREIGN KEY (`requestedById`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `approval_steps` ADD CONSTRAINT `approval_steps_requestId_fkey` FOREIGN KEY (`requestId`) REFERENCES `approval_requests`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `approval_steps` ADD CONSTRAINT `approval_steps_assigneeId_fkey` FOREIGN KEY (`assigneeId`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `social_client_profiles` ADD CONSTRAINT `social_client_profiles_clientId_fkey` FOREIGN KEY (`clientId`) REFERENCES `clients`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `social_team_members` ADD CONSTRAINT `social_team_members_profileId_fkey` FOREIGN KEY (`profileId`) REFERENCES `social_client_profiles`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `social_team_members` ADD CONSTRAINT `social_team_members_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `marketing_plans` ADD CONSTRAINT `marketing_plans_clientId_fkey` FOREIGN KEY (`clientId`) REFERENCES `clients`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `marketing_plans` ADD CONSTRAINT `marketing_plans_projectId_fkey` FOREIGN KEY (`projectId`) REFERENCES `projects`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `plan_deliverables` ADD CONSTRAINT `plan_deliverables_planId_fkey` FOREIGN KEY (`planId`) REFERENCES `marketing_plans`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `plan_deliverables` ADD CONSTRAINT `plan_deliverables_contentTypeId_fkey` FOREIGN KEY (`contentTypeId`) REFERENCES `content_types`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `campaigns` ADD CONSTRAINT `campaigns_clientId_fkey` FOREIGN KEY (`clientId`) REFERENCES `clients`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `campaigns` ADD CONSTRAINT `campaigns_planId_fkey` FOREIGN KEY (`planId`) REFERENCES `marketing_plans`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `campaigns` ADD CONSTRAINT `campaigns_projectId_fkey` FOREIGN KEY (`projectId`) REFERENCES `projects`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `workflow_states` ADD CONSTRAINT `workflow_states_workflowId_fkey` FOREIGN KEY (`workflowId`) REFERENCES `workflows`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `workflow_transitions` ADD CONSTRAINT `workflow_transitions_workflowId_fkey` FOREIGN KEY (`workflowId`) REFERENCES `workflows`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `content_items` ADD CONSTRAINT `content_items_clientId_fkey` FOREIGN KEY (`clientId`) REFERENCES `clients`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `content_items` ADD CONSTRAINT `content_items_campaignId_fkey` FOREIGN KEY (`campaignId`) REFERENCES `campaigns`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `content_items` ADD CONSTRAINT `content_items_projectId_fkey` FOREIGN KEY (`projectId`) REFERENCES `projects`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `content_items` ADD CONSTRAINT `content_items_planId_fkey` FOREIGN KEY (`planId`) REFERENCES `marketing_plans`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `content_items` ADD CONSTRAINT `content_items_contentTypeId_fkey` FOREIGN KEY (`contentTypeId`) REFERENCES `content_types`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `content_assignees` ADD CONSTRAINT `content_assignees_contentItemId_fkey` FOREIGN KEY (`contentItemId`) REFERENCES `content_items`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `content_assignees` ADD CONSTRAINT `content_assignees_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `content_versions` ADD CONSTRAINT `content_versions_contentItemId_fkey` FOREIGN KEY (`contentItemId`) REFERENCES `content_items`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `research_items` ADD CONSTRAINT `research_items_clientId_fkey` FOREIGN KEY (`clientId`) REFERENCES `clients`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `research_items` ADD CONSTRAINT `research_items_campaignId_fkey` FOREIGN KEY (`campaignId`) REFERENCES `campaigns`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `research_items` ADD CONSTRAINT `research_items_authorId_fkey` FOREIGN KEY (`authorId`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `content_research` ADD CONSTRAINT `content_research_contentItemId_fkey` FOREIGN KEY (`contentItemId`) REFERENCES `content_items`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `content_research` ADD CONSTRAINT `content_research_researchId_fkey` FOREIGN KEY (`researchId`) REFERENCES `research_items`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ai_generations` ADD CONSTRAINT `ai_generations_contentItemId_fkey` FOREIGN KEY (`contentItemId`) REFERENCES `content_items`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `ai_generations` ADD CONSTRAINT `ai_generations_createdById_fkey` FOREIGN KEY (`createdById`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `social_accounts` ADD CONSTRAINT `social_accounts_clientId_fkey` FOREIGN KEY (`clientId`) REFERENCES `clients`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `publish_jobs` ADD CONSTRAINT `publish_jobs_contentItemId_fkey` FOREIGN KEY (`contentItemId`) REFERENCES `content_items`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `publish_jobs` ADD CONSTRAINT `publish_jobs_socialAccountId_fkey` FOREIGN KEY (`socialAccountId`) REFERENCES `social_accounts`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `ad_campaigns` ADD CONSTRAINT `ad_campaigns_clientId_fkey` FOREIGN KEY (`clientId`) REFERENCES `clients`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ad_campaigns` ADD CONSTRAINT `ad_campaigns_campaignId_fkey` FOREIGN KEY (`campaignId`) REFERENCES `campaigns`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `ad_metrics` ADD CONSTRAINT `ad_metrics_adCampaignId_fkey` FOREIGN KEY (`adCampaignId`) REFERENCES `ad_campaigns`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ad_metrics` ADD CONSTRAINT `ad_metrics_contentItemId_fkey` FOREIGN KEY (`contentItemId`) REFERENCES `content_items`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `client_reports` ADD CONSTRAINT `client_reports_clientId_fkey` FOREIGN KEY (`clientId`) REFERENCES `clients`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `journals` ADD CONSTRAINT `journals_createdById_fkey` FOREIGN KEY (`createdById`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `journals` ADD CONSTRAINT `journals_clientId_fkey` FOREIGN KEY (`clientId`) REFERENCES `clients`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `journals` ADD CONSTRAINT `journals_employeeId_fkey` FOREIGN KEY (`employeeId`) REFERENCES `employees`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `journals` ADD CONSTRAINT `journals_supplierId_fkey` FOREIGN KEY (`supplierId`) REFERENCES `suppliers`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `journals` ADD CONSTRAINT `journals_reversalOfId_fkey` FOREIGN KEY (`reversalOfId`) REFERENCES `journals`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `journal_lines` ADD CONSTRAINT `journal_lines_journalId_fkey` FOREIGN KEY (`journalId`) REFERENCES `journals`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `journal_lines` ADD CONSTRAINT `journal_lines_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `accounts`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `journal_lines` ADD CONSTRAINT `journal_lines_projectId_fkey` FOREIGN KEY (`projectId`) REFERENCES `projects`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `journal_lines` ADD CONSTRAINT `journal_lines_clientId_fkey` FOREIGN KEY (`clientId`) REFERENCES `clients`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `invoices` ADD CONSTRAINT `invoices_clientId_fkey` FOREIGN KEY (`clientId`) REFERENCES `clients`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `invoices` ADD CONSTRAINT `invoices_projectId_fkey` FOREIGN KEY (`projectId`) REFERENCES `projects`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `invoices` ADD CONSTRAINT `invoices_milestoneId_fkey` FOREIGN KEY (`milestoneId`) REFERENCES `milestones`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `invoices` ADD CONSTRAINT `invoices_subscriptionId_fkey` FOREIGN KEY (`subscriptionId`) REFERENCES `client_subscriptions`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `invoices` ADD CONSTRAINT `invoices_billingItemId_fkey` FOREIGN KEY (`billingItemId`) REFERENCES `billing_schedule_items`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `invoice_items` ADD CONSTRAINT `invoice_items_invoiceId_fkey` FOREIGN KEY (`invoiceId`) REFERENCES `invoices`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `invoice_items` ADD CONSTRAINT `invoice_items_serviceId_fkey` FOREIGN KEY (`serviceId`) REFERENCES `services`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `invoice_links` ADD CONSTRAINT `invoice_links_invoiceId_fkey` FOREIGN KEY (`invoiceId`) REFERENCES `invoices`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `receipts` ADD CONSTRAINT `receipts_invoiceId_fkey` FOREIGN KEY (`invoiceId`) REFERENCES `invoices`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `payment_submissions` ADD CONSTRAINT `payment_submissions_invoiceId_fkey` FOREIGN KEY (`invoiceId`) REFERENCES `invoices`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `billing_schedules` ADD CONSTRAINT `billing_schedules_clientId_fkey` FOREIGN KEY (`clientId`) REFERENCES `clients`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `billing_schedules` ADD CONSTRAINT `billing_schedules_projectId_fkey` FOREIGN KEY (`projectId`) REFERENCES `projects`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `billing_schedules` ADD CONSTRAINT `billing_schedules_subscriptionId_fkey` FOREIGN KEY (`subscriptionId`) REFERENCES `client_subscriptions`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `ad_budget_entries` ADD CONSTRAINT `ad_budget_entries_clientId_fkey` FOREIGN KEY (`clientId`) REFERENCES `clients`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `ad_budget_entries` ADD CONSTRAINT `ad_budget_entries_subscriptionId_fkey` FOREIGN KEY (`subscriptionId`) REFERENCES `client_subscriptions`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `billing_schedule_items` ADD CONSTRAINT `billing_schedule_items_scheduleId_fkey` FOREIGN KEY (`scheduleId`) REFERENCES `billing_schedules`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `expenses` ADD CONSTRAINT `expenses_accountId_fkey` FOREIGN KEY (`accountId`) REFERENCES `accounts`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `expenses` ADD CONSTRAINT `expenses_supplierId_fkey` FOREIGN KEY (`supplierId`) REFERENCES `suppliers`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `expenses` ADD CONSTRAINT `expenses_projectId_fkey` FOREIGN KEY (`projectId`) REFERENCES `projects`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `expenses` ADD CONSTRAINT `expenses_clientId_fkey` FOREIGN KEY (`clientId`) REFERENCES `clients`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `payslips` ADD CONSTRAINT `payslips_employeeId_fkey` FOREIGN KEY (`employeeId`) REFERENCES `employees`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `team_fees` ADD CONSTRAINT `team_fees_employeeId_fkey` FOREIGN KEY (`employeeId`) REFERENCES `employees`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `team_payments` ADD CONSTRAINT `team_payments_employeeId_fkey` FOREIGN KEY (`employeeId`) REFERENCES `employees`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `team_payments` ADD CONSTRAINT `team_payments_feeId_fkey` FOREIGN KEY (`feeId`) REFERENCES `team_fees`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `commission_agreements` ADD CONSTRAINT `commission_agreements_employeeId_fkey` FOREIGN KEY (`employeeId`) REFERENCES `employees`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `chat_threads` ADD CONSTRAINT `chat_threads_departmentId_fkey` FOREIGN KEY (`departmentId`) REFERENCES `departments`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `chat_threads` ADD CONSTRAINT `chat_threads_projectId_fkey` FOREIGN KEY (`projectId`) REFERENCES `projects`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `chat_threads` ADD CONSTRAINT `chat_threads_clientId_fkey` FOREIGN KEY (`clientId`) REFERENCES `clients`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `chat_members` ADD CONSTRAINT `chat_members_threadId_fkey` FOREIGN KEY (`threadId`) REFERENCES `chat_threads`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `chat_members` ADD CONSTRAINT `chat_members_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `chat_messages` ADD CONSTRAINT `chat_messages_threadId_fkey` FOREIGN KEY (`threadId`) REFERENCES `chat_threads`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `chat_messages` ADD CONSTRAINT `chat_messages_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `chat_messages` ADD CONSTRAINT `chat_messages_replyToId_fkey` FOREIGN KEY (`replyToId`) REFERENCES `chat_messages`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `chat_message_hidden` ADD CONSTRAINT `chat_message_hidden_messageId_fkey` FOREIGN KEY (`messageId`) REFERENCES `chat_messages`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `chat_reactions` ADD CONSTRAINT `chat_reactions_messageId_fkey` FOREIGN KEY (`messageId`) REFERENCES `chat_messages`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `chat_reactions` ADD CONSTRAINT `chat_reactions_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `sales_campaigns` ADD CONSTRAINT `sales_campaigns_ownerId_fkey` FOREIGN KEY (`ownerId`) REFERENCES `users`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `campaign_access` ADD CONSTRAINT `campaign_access_campaignId_fkey` FOREIGN KEY (`campaignId`) REFERENCES `sales_campaigns`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `campaign_proposals` ADD CONSTRAINT `campaign_proposals_campaignId_fkey` FOREIGN KEY (`campaignId`) REFERENCES `sales_campaigns`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `campaign_packages` ADD CONSTRAINT `campaign_packages_campaignId_fkey` FOREIGN KEY (`campaignId`) REFERENCES `sales_campaigns`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `trial_enrollments` ADD CONSTRAINT `trial_enrollments_campaignId_fkey` FOREIGN KEY (`campaignId`) REFERENCES `sales_campaigns`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `trial_enrollments` ADD CONSTRAINT `trial_enrollments_leadId_fkey` FOREIGN KEY (`leadId`) REFERENCES `leads`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `trial_enrollments` ADD CONSTRAINT `trial_enrollments_clientId_fkey` FOREIGN KEY (`clientId`) REFERENCES `clients`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `trial_milestones` ADD CONSTRAINT `trial_milestones_trialId_fkey` FOREIGN KEY (`trialId`) REFERENCES `trial_enrollments`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `training_modules` ADD CONSTRAINT `training_modules_programId_fkey` FOREIGN KEY (`programId`) REFERENCES `training_programs`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `training_enrollments` ADD CONSTRAINT `training_enrollments_programId_fkey` FOREIGN KEY (`programId`) REFERENCES `training_programs`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `training_enrollments` ADD CONSTRAINT `training_enrollments_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `training_progress` ADD CONSTRAINT `training_progress_enrollmentId_fkey` FOREIGN KEY (`enrollmentId`) REFERENCES `training_enrollments`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `training_progress` ADD CONSTRAINT `training_progress_moduleId_fkey` FOREIGN KEY (`moduleId`) REFERENCES `training_modules`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `lead_research` ADD CONSTRAINT `lead_research_linkedLeadId_fkey` FOREIGN KEY (`linkedLeadId`) REFERENCES `leads`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `lead_communications` ADD CONSTRAINT `lead_communications_leadId_fkey` FOREIGN KEY (`leadId`) REFERENCES `leads`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `lead_communications` ADD CONSTRAINT `lead_communications_researchId_fkey` FOREIGN KEY (`researchId`) REFERENCES `lead_research`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `lead_email_activities` ADD CONSTRAINT `lead_email_activities_researchId_fkey` FOREIGN KEY (`researchId`) REFERENCES `lead_research`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `lead_email_activities` ADD CONSTRAINT `lead_email_activities_leadId_fkey` FOREIGN KEY (`leadId`) REFERENCES `leads`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `lead_probability_changes` ADD CONSTRAINT `lead_probability_changes_leadId_fkey` FOREIGN KEY (`leadId`) REFERENCES `leads`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `lead_qualifications` ADD CONSTRAINT `lead_qualifications_leadId_fkey` FOREIGN KEY (`leadId`) REFERENCES `leads`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `lead_contact_events` ADD CONSTRAINT `lead_contact_events_leadId_fkey` FOREIGN KEY (`leadId`) REFERENCES `leads`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `lead_win_events` ADD CONSTRAINT `lead_win_events_leadId_fkey` FOREIGN KEY (`leadId`) REFERENCES `leads`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `lead_lost_events` ADD CONSTRAINT `lead_lost_events_leadId_fkey` FOREIGN KEY (`leadId`) REFERENCES `leads`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `lead_stage_history` ADD CONSTRAINT `lead_stage_history_leadId_fkey` FOREIGN KEY (`leadId`) REFERENCES `leads`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `lead_assignments` ADD CONSTRAINT `lead_assignments_leadId_fkey` FOREIGN KEY (`leadId`) REFERENCES `leads`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `lead_follow_ups` ADD CONSTRAINT `lead_follow_ups_leadId_fkey` FOREIGN KEY (`leadId`) REFERENCES `leads`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- Full-text search for chat (Prisma does not manage this index)
CREATE FULLTEXT INDEX `chat_messages_body_ft` ON `chat_messages`(`body`);

SET FOREIGN_KEY_CHECKS = 1;
