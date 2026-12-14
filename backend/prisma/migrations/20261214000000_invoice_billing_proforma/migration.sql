-- Additive only: existing invoices, clients, journals and number sequences are untouched.

-- AlterTable: Pro Forma invoices (no ledger posting, own number series)
ALTER TABLE `invoices` MODIFY `status` ENUM('DRAFT', 'ISSUED', 'PARTIAL', 'PAID', 'VOID', 'PRO_FORMA') NOT NULL DEFAULT 'ISSUED';

-- AlterTable: per-line ledger allocation (revenue account or client-funded advertising)
ALTER TABLE `invoice_items` ADD COLUMN `accountCode` VARCHAR(20) NULL,
    ADD COLUMN `kind` VARCHAR(20) NOT NULL DEFAULT 'service';

-- AlterTable: client billing details
ALTER TABLE `clients` ADD COLUMN `registrationNo` VARCHAR(60) NULL,
    ADD COLUMN `vatNumber` VARCHAR(40) NULL,
    ADD COLUMN `phone2` VARCHAR(40) NULL,
    ADD COLUMN `billingAddress` TEXT NULL;

-- AlterTable: contact designation / second phone / billing contact
ALTER TABLE `client_contacts` ADD COLUMN `phone2` VARCHAR(40) NULL,
    ADD COLUMN `isBilling` BOOLEAN NOT NULL DEFAULT false;
