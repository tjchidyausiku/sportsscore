import type { SportView, TableColumn, TableConfig } from '@ss/sdk';

/** The table in force for a season: its own settings, else the sport's default. */
export function effectiveConfig(
  season: { tableConfig: TableConfig | null },
  sport: Pick<SportView, 'table'>,
): TableConfig {
  return season.tableConfig ?? sport.table;
}

/** A column whose value comes from an editable equation. */
export function isEditable(column: TableColumn): column is TableColumn & { expr: string } {
  return column.kind !== 'gamesBack' && column.expr !== undefined;
}

/** A table value as its column's format shows it; a column the snapshot lacks is a dash. */
export function formatValue(value: number | undefined, format: TableColumn['format']): string {
  if (value === undefined) return '–';
  if (format === 'dec1') return value.toFixed(1);
  if (format === 'dec3') return value.toFixed(3);
  return String(value);
}
