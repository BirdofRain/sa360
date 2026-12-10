-- Each niche on a destination owns one tab (destinationId, role). Reserve the
-- reverse mapping as well so simultaneous setup cannot bind a tab to two niches.
CREATE UNIQUE INDEX "CompanySheetsTab_niche_worksheet_key"
  ON "CompanySheetsTabContract" ("destinationId", "worksheetId")
  WHERE "role" LIKE 'campaign:%' AND "worksheetId" IS NOT NULL;
