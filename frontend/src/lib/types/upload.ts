export type ImportType = 'booking' | 'expense' | 'investor';

export interface ImportFileResult {
  fileName: string;
  skipped: boolean;
  inserted: number;
}

// Mirrors the result object every scripts/lib/*Importer.js function returns
// (see scripts/BACKEND_INTEGRATION.md section 4). Bookings/expenses use the
// files/totalInserted/filesSkipped fields; investor uses the
// facilitiesProcessed/monthsInserted/disbursementsInserted fields instead —
// both always carry warnings/log, and refused/problems only appear when the
// investor validation guard rejects the workbook.
export interface ImportResult {
  ok: boolean;
  dryRun: boolean;
  refused?: boolean;
  problems?: string[];
  filesProcessed?: number;
  filesSkipped?: number;
  totalInserted?: number;
  warningCount?: number;
  files?: ImportFileResult[];
  warnings: string[];
  log?: string[];
  facilitiesProcessed?: number;
  monthsInserted?: number;
  disbursementsInserted?: number;
}
