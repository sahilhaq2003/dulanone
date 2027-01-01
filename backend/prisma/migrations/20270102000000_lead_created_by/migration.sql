-- Who created a lead. Additive; unknown creators stay empty.
ALTER TABLE `leads` ADD COLUMN `createdById` INTEGER NULL;
CREATE INDEX `leads_createdById_idx` ON `leads`(`createdById`);

-- Existing leads, most direct evidence first. 1: the activity log entry of the creation.
UPDATE `leads` l
JOIN (SELECT CAST(`entityId` AS UNSIGNED) AS leadId, MIN(`id`) AS firstId FROM `audit_logs` WHERE `entityType` = 'leads' AND `action` IN ('leads.created', 'campaigns.lead_created') AND `userId` IS NOT NULL GROUP BY CAST(`entityId` AS UNSIGNED)) f ON f.leadId = l.`id`
JOIN `audit_logs` a ON a.`id` = f.firstId
SET l.`createdById` = a.`userId`;
-- 2: the import that added it.
UPDATE `leads` l JOIN `lead_import_batches` b ON JSON_CONTAINS(JSON_EXTRACT(b.`result`, '$.created'), CAST(l.`id` AS CHAR))
SET l.`createdById` = b.`userId` WHERE l.`createdById` IS NULL;
-- 3: a lead that came from research was created by its researcher.
UPDATE `leads` l JOIN `lead_research` r ON r.`id` = l.`researchId`
SET l.`createdById` = r.`researcherId` WHERE l.`createdById` IS NULL;
