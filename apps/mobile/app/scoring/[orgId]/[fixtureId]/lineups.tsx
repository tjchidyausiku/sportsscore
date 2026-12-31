import { usePreventRemove } from 'expo-router';
import { useMemo, useState } from 'react';
import { View } from 'react-native';
import { useI18n } from '@/i18n';
import {
  changedSides,
  draftOf,
  emptyBibs,
  lineupSteps,
  nextPart,
  problemOf,
  type Draft,
  type DraftPlayer,
  type LineupProblem,
  type Part,
} from '@/scoring/lineup';
import { matchScreen } from '@/scoring/MatchGate';
import { MatchNotices } from '@/scoring/MatchNotices';
import { SIDES, type Side } from '@/scoring/rules';
import { ClearSignOffs } from '@/scoring/SignedOff';
import { useMatch } from '@/scoring/useMatch';
import { useOnce } from '@/scoring/useOnce';
import { useWords } from '@/scoring/words';
import { usePalette } from '@/theme';
import {
  Banner,
  Button,
  ConfirmSheet,
  Icon,
  ListRow,
  Screen,
  Sheet,
  Text,
  TextField,
  type IconName,
} from '@/ui';

export default matchScreen(Lineups);

const PARTS: Record<Part, { text: string; icon: IconName }> = {
  starting: { text: 'mobile.lineups.starting', icon: 'checkmark-circle' },
  bench: { text: 'mobile.lineups.bench', icon: 'time-outline' },
  out: { text: 'mobile.lineups.out', icon: 'remove-circle-outline' },
};

/** Who plays, who is on the bench, and in which shirt. */
function Lineups({ fixtureId }: { fixtureId: string }) {
  const { t } = useI18n();
  const c = usePalette();
  const view = useMatch(fixtureId);
  const words = useWords(view);
  const { match, pack, def, act } = view;
  const once = useOnce();

  const saved = useMemo<Draft>(
    () => ({ home: draftOf(pack, match, 'home'), away: draftOf(pack, match, 'away') }),
    [pack, match],
  );
  /** Only the teams that were changed here: the others follow what the server has. */
  const [edits, setEdits] = useState<Partial<Draft>>({});
  const draft: Draft = { ...saved, ...edits };
  const [side, setSide] = useState<Side>(() => SIDES.find(view.seat.setsLineup) ?? 'home');
  const [editing, setEditing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Positions nobody plays: the question before saving without them. */
  const [short, setShort] = useState<string | null>(null);
  /** Asking whether the sign-offs may go. */
  const [clearing, setClearing] = useState(false);
  const [leaving, setLeaving] = useState<(() => void) | null>(null);
  const [left, setLeft] = useState(false);

  const changed = changedSides(saved, draft).filter(view.seat.setsLineup);
  usePreventRemove(changed.length > 0 && !left, ({ repeat }) => setLeaving(() => repeat));

  const nameOf = (p: DraftPlayer) => p.name || t('mobile.player.unnamed');
  const numbered = (p: DraftPlayer) => [p.shirt, nameOf(p)].filter(Boolean).join(' ');

  function change(playerId: string, more: Partial<DraftPlayer>): void {
    setError(null);
    setEdits((now) => ({
      ...now,
      [side]: (now[side] ?? saved[side]).map((p) =>
        p.playerId === playerId ? { ...p, ...more } : p,
      ),
    }));
  }

  function explain(of: Side, problem: LineupProblem): string {
    const team = words.team(of);
    switch (problem.kind) {
      case 'tooMany':
        return t('mobile.lineups.tooMany', { team, most: problem.most });
      case 'shirtTwice':
      case 'bibTwice': {
        const [first, second] = problem.players.map(nameOf) as [string, string];
        return problem.kind === 'shirtTwice'
          ? t('mobile.lineups.shirtTwice', { team, first, second, number: problem.shirt })
          : t('mobile.lineups.bibTwice', {
              team,
              first,
              second,
              position: words.position(problem.position),
            });
      }
      case 'shirt':
        return t('mobile.lineups.shirtInvalid', { team, player: nameOf(problem.player) });
      case 'otherTeam':
        return t('mobile.lineups.otherTeam', { player: nameOf(problem.player) });
      case 'inMatch':
        return t('mobile.lineups.inMatch', { team, player: nameOf(problem.player) });
      case 'noBib':
        return t('mobile.lineups.noBib', { team, player: nameOf(problem.player) });
    }
  }

  async function save({ short: evenShort = false, clear = false } = {}): Promise<void> {
    setError(null);
    setShort(null);
    setClearing(false);
    for (const of of changed) {
      const problem = problemOf(def, match, draft, of);
      if (problem) {
        setSide(of);
        return setError(explain(of, problem));
      }
    }
    const missing = changed.flatMap((of) => {
      const positions = emptyBibs(def, draft[of]).map(words.position).join(', ');
      return positions ? [t('mobile.lineups.short', { team: words.team(of), positions })] : [];
    });
    if (missing.length > 0 && !evenShort) return setShort(missing.join('\n'));
    if (match.signOffs.length > 0 && !clear) return setClearing(true);
    const ops = lineupSteps(saved, draft).map(({ side: of, entries }) => ({
      kind: 'lineup' as const,
      teamId: pack.fixture[of].id,
      entries,
    }));
    const done = await once(
      'lineups',
      () => act(...ops),
      (err) => setError(words.failure(err)),
    );
    if (done === true) setEdits({});
  }

  const editable = view.seat.setsLineup(side);
  const players = editable ? draft[side] : saved[side].filter((p) => p.part !== 'out');
  const anyEditable = SIDES.some(view.seat.setsLineup);
  const edited = players.find((p) => p.playerId === editing);
  return (
    <Screen>
      <MatchNotices view={view} />
      {match.clock.period > 0 && <Banner tone="info" text={t('mobile.lineups.started')} />}
      <View>
        {SIDES.map((of) => (
          <ListRow
            key={of}
            title={words.team(of)}
            accessibilityLabel={words.team(of)}
            checked={side === of}
            onPress={() => setSide(of)}
            trailing={side === of && <Icon name="checkmark" color={c.link} />}
          />
        ))}
      </View>
      <Text muted>
        {editable
          ? t('mobile.lineups.help')
          : t('mobile.lineups.readOnly', { team: words.team(side) })}
      </Text>
      {players.length === 0 && (
        <Text>
          {t(editable ? 'mobile.lineups.noSquad' : 'mobile.match.lineupNone', {
            team: words.team(side),
          })}
        </Text>
      )}
      <View>
        {players.map((p) => {
          const { text, icon } = PARTS[p.part];
          const position = p.position === null ? null : words.position(p.position);
          return (
            <View key={p.playerId} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <View style={{ flex: 1 }}>
                <ListRow
                  leading={<Icon name={icon} color={p.part === 'out' ? c.muted : c.link} />}
                  title={numbered(p)}
                  subtitle={[t(text), position].filter(Boolean).join(' · ')}
                  accessibilityLabel={[numbered(p), position, t(text)].filter(Boolean).join(', ')}
                  accessibilityHint={t('mobile.lineups.tapHint')}
                  onPress={
                    editable ? () => change(p.playerId, { part: nextPart[p.part] }) : undefined
                  }
                />
              </View>
              {editable && (
                <Button
                  kind="secondary"
                  label={t('common.edit')}
                  accessibilityLabel={t('mobile.lineups.edit', { player: numbered(p) })}
                  onPress={() => setEditing(p.playerId)}
                />
              )}
            </View>
          );
        })}
      </View>
      {editable &&
        players.some((p) => p.part === 'out') &&
        players.some((p) => p.part === 'starting') && (
          <Button
            kind="secondary"
            label={t('mobile.lineups.restToBench')}
            onPress={() => {
              setError(null);
              setEdits({
                ...edits,
                [side]: players.map((p) => (p.part === 'out' ? { ...p, part: 'bench' } : p)),
              });
            }}
          />
        )}
      {error && <Banner tone="error" text={error} />}
      {anyEditable && (
        <>
          <Text muted>
            {t(changed.length > 0 ? 'mobile.lineups.unsaved' : 'mobile.lineups.saved')}
          </Text>
          <Button
            label={t('mobile.lineups.save')}
            disabled={changed.length === 0}
            onPress={() => void save()}
          />
        </>
      )}
      {edited && editable && (
        <Sheet title={edited.name || t('mobile.player.unnamed')} onClose={() => setEditing(null)}>
          <TextField
            label={t('mobile.lineups.shirt')}
            value={edited.shirt}
            onChangeText={(text) => change(edited.playerId, { shirt: text.trim() })}
            keyboardType="number-pad"
            maxLength={3}
          />
          <View>
            {[null, ...def.positions.map(({ key }) => key)].map((key) => (
              <ListRow
                key={key ?? ''}
                title={key === null ? t('mobile.lineups.noPosition') : words.position(key)}
                checked={edited.position === key}
                trailing={edited.position === key && <Icon name="checkmark" color={c.link} />}
                onPress={() => change(edited.playerId, { position: key })}
              />
            ))}
          </View>
          <Button label={t('mobile.lineups.done')} onPress={() => setEditing(null)} />
        </Sheet>
      )}
      <ConfirmSheet
        visible={short !== null}
        title={t('mobile.lineups.shortTitle')}
        text={short ?? ''}
        choices={[
          { label: t('mobile.lineups.shortYes'), onPress: () => void save({ short: true }) },
        ]}
        cancelLabel={t('common.cancel')}
        onCancel={() => setShort(null)}
      />
      {clearing && (
        <ClearSignOffs
          view={view}
          words={words}
          onYes={() => void save({ short: true, clear: true })}
          onCancel={() => setClearing(false)}
        />
      )}
      <ConfirmSheet
        visible={leaving !== null}
        title={t('mobile.lineups.leaveTitle')}
        text={t('mobile.lineups.leaveText')}
        choices={[
          {
            label: t('mobile.lineups.leave'),
            kind: 'danger',
            onPress: () => {
              setLeft(true);
              leaving?.();
            },
          },
        ]}
        cancelLabel={t('common.cancel')}
        onCancel={() => setLeaving(null)}
      />
    </Screen>
  );
}
