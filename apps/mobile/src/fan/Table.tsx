import type { Translator } from '@ss/i18n';
import type { PublicStandings, StandingsTables, TableColumn } from '@ss/sdk';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Pressable, ScrollView, useWindowDimensions, View } from 'react-native';
import { useI18n } from '@/i18n';
import { TARGET, usePalette } from '@/theme';
import { ListRow, Text } from '@/ui';
import { Choice } from './Choice';
import { teamLabel, word } from './words';

const POINTS = 'PTS';
/** With larger text there is no room left beside the names. */
const MAX_SCALE = 1.6;

/** A value as its column shows it; one that the table lacks is a dash. */
function valueText(value: number | undefined, format: TableColumn['format']): string {
  if (typeof value !== 'number') return '–';
  if (format === 'dec1') return value.toFixed(1);
  if (format === 'dec3') return value.toFixed(3);
  return String(value);
}

/** What the organisers changed for a team: "3 points deducted". What cancels out is left out. */
function changesOf(t: Translator, { adjustments, columns }: PublicStandings, teamId: string) {
  return columns.flatMap(({ key, labelKey }) => {
    const sum = adjustments
      .filter((a) => a.teamId === teamId && a.column === key)
      .reduce((n, { delta }) => n + delta, 0);
    if (sum === 0) return [];
    const count = Math.abs(sum);
    if (key !== POINTS) {
      const amount = `${sum > 0 ? '+' : '−'}${count}`;
      return [t('public.columnChanged', { amount, column: word(t, labelKey, key) })];
    }
    const [one, more] =
      sum > 0
        ? ['public.pointAdded', 'public.pointsAdded']
        : ['public.pointDeducted', 'public.pointsDeducted'];
    return [t((count === 1 ? one : more) as string, { count })];
  });
}

/**
 * The table of a division. The names stay while the numbers scroll sideways; with large text
 * the numbers are written out below each name. A screen reader gets a whole row at once.
 */
export function Table({ slug, standings }: { slug: string; standings: PublicStandings }) {
  const { t } = useI18n();
  const c = usePalette();
  const router = useRouter();
  const { width, fontScale } = useWindowDimensions();
  const [view, setView] = useState<keyof StandingsTables>('overall');
  /** A name can take several lines; the numbers beside it are as high. */
  const [heights, setHeights] = useState<Record<string, number>>({});
  const { columns, tables, teams } = standings;
  const rows = (tables?.[view] ?? []).map((row) => {
    const team = teams.find(({ id }) => id === row.teamId);
    const name = team ? teamLabel(t, team, teams) : row.teamName;
    const values = columns.map(({ key, labelKey, format }) => ({
      key,
      text: valueText(row.values[key], format),
      column: word(t, labelKey, key),
    }));
    const written = values.map(({ column, text }) =>
      t('mobile.table.value', { column, value: text }),
    );
    // The home and away tables do not count them.
    const changes = view === 'overall' ? changesOf(t, standings, row.teamId) : [];
    const title = t('mobile.table.team', { position: row.position, team: name });
    return {
      ...{ id: row.teamId, position: row.position, name, title, values, written, changes },
      label: [title, ...written, ...changes].join(', '),
      open: () => router.push(`/team/${slug}/${row.teamId}`),
    };
  });

  const measured = (key: string) => ({
    onLayout: (event: { nativeEvent: { layout: { height: number } } }) => {
      const { height } = event.nativeEvent.layout;
      setHeights((all) => (all[key] === height ? all : { ...all, [key]: height }));
    },
  });
  const line = { borderBottomWidth: 1, borderBottomColor: c.line } as const;
  const cell = { minWidth: 48 * Math.max(1, fontScale), paddingHorizontal: 6 } as const;
  const numbers = { textAlign: 'right', fontVariant: ['tabular-nums' as const] } as const;

  return (
    <View style={{ gap: 12 }}>
      <Choice
        label={t('mobile.org.whichTable')}
        value={view}
        onChange={setView}
        options={[
          { key: 'overall', label: t('standings.overall') },
          { key: 'home', label: t('standings.home') },
          { key: 'away', label: t('standings.away') },
        ]}
      />
      {rows.length === 0 && (
        <Text muted>{t(tables ? 'standings.empty' : 'standings.noTable')}</Text>
      )}
      {rows.length > 0 && fontScale > MAX_SCALE && (
        <View>
          {rows.map(({ id, title, written, changes, label, open }) => (
            <ListRow
              key={id}
              title={title}
              subtitle={[written.join(' · '), ...changes].join('\n')}
              accessibilityLabel={label}
              onPress={open}
            />
          ))}
        </View>
      )}
      {rows.length > 0 && fontScale <= MAX_SCALE && (
        <>
          <View style={{ flexDirection: 'row' }}>
            <View style={{ width: Math.min(width * 0.5, 280) }}>
              <View {...measured('head')} style={[line, { justifyContent: 'flex-end' }]}>
                <Text kind="small" muted style={{ paddingVertical: 8 }}>
                  {t('standings.team')}
                </Text>
              </View>
              {rows.map(({ id, position, name, changes, label, open }) => (
                <Pressable
                  key={id}
                  {...measured(id)}
                  accessibilityRole="button"
                  accessibilityLabel={label}
                  onPress={open}
                  style={({ pressed }) => ({
                    ...line,
                    minHeight: TARGET,
                    minWidth: TARGET,
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 8,
                    paddingVertical: 8,
                    backgroundColor: pressed ? c.pressed : undefined,
                  })}
                >
                  <Text kind="small" style={{ ...numbers, minWidth: 20 * fontScale }}>
                    {position}
                  </Text>
                  <View style={{ flex: 1 }}>
                    <Text kind="strong">{name}</Text>
                    {changes.map((change) => (
                      <Text key={change} kind="small" muted>
                        {change}
                      </Text>
                    ))}
                  </View>
                </Pressable>
              ))}
            </View>
            {/* Each row is read out with its name. */}
            <ScrollView
              testID="numbers"
              horizontal
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              style={{ flex: 1, borderLeftWidth: 1, borderLeftColor: c.line }}
              contentContainerStyle={{ flexGrow: 1, justifyContent: 'flex-end' }}
            >
              {columns.map(({ key }, i) => (
                <View key={key}>
                  <View style={[line, cell, { height: heights.head, justifyContent: 'flex-end' }]}>
                    <Text kind="small" muted style={{ ...numbers, paddingVertical: 8 }}>
                      {key}
                    </Text>
                  </View>
                  {rows.map(({ id, values }) => (
                    <View
                      key={id}
                      style={[
                        line,
                        cell,
                        { minHeight: TARGET, height: heights[id], justifyContent: 'center' },
                      ]}
                    >
                      <Text kind={key === POINTS ? 'strong' : 'body'} style={numbers}>
                        {values[i]?.text}
                      </Text>
                    </View>
                  ))}
                </View>
              ))}
            </ScrollView>
          </View>
          <Text kind="small" muted accessibilityElementsHidden importantForAccessibility="no">
            {columns.map(({ key, labelKey }) => `${key}: ${word(t, labelKey, key)}`).join(' · ')}
          </Text>
        </>
      )}
    </View>
  );
}
