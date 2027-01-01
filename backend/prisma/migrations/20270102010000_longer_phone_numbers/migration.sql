-- Research accepts 60 characters (several numbers in one field). A lead made from it, and the client made from that lead, must hold the same value.
ALTER TABLE `leads` MODIFY `phone` VARCHAR(60) NULL;
ALTER TABLE `clients` MODIFY `phone` VARCHAR(60) NULL, MODIFY `phone2` VARCHAR(60) NULL;
ALTER TABLE `client_contacts` MODIFY `phone` VARCHAR(60) NULL, MODIFY `phone2` VARCHAR(60) NULL;
