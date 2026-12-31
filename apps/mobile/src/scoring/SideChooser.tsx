import { useState } from 'react';
import { View } from 'react-native';
import { useI18n } from '@/i18n';
import { Banner, Button, Sheet, SheetSteps, Text } from '@/ui';
import { otherSide, SIDES, type Side } from './rules';
import { holderOf, partsToTake, seatOf } from './seating';
import { TakeSheet } from './TakeSheet';
import type { MatchView } from './useMatch';

/** Whether to offer recording for a team that is not the user's: nobody of its own does. */
const isCoverable = ({ pack }: MatchView, side: Side): boolean => {
  const seat = seatOf(pack, side);
  return !seat || seat.kind === 'covering';
};

/** What the user can record, other than what they do now. */
export function optionsOf(view: MatchView): Side[][] {
  const { mySides } = view.pack;
  const [own] = mySides;
  const all: Side[][] =
    mySides.length === 2
      ? [[...SIDES], ['home'], ['away']]
      : own === undefined
        ? []
        : isCoverable(view, otherSide(own))
          ? [[own], [...SIDES]]
          : [[own]];
  return all.filter((sides) => sides.join() !== view.seat.sides?.join());
}

/** Records these sides from now on, after a question when another phone has one of them. */
export function useChoose(view: MatchView, onChosen: () => void) {
  const { t } = useI18n();
  const [taking, setTaking] = useState<Side[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function choose(sides: Side[]): Promise<void> {
    setError(null);
    if (partsToTake(view.pack, view.seat.deviceId, sides).length > 0) return setTaking(sides);
    const became = await view.choose(sides, []);
    if (became === 'done') onChosen();
    else if (typeof became === 'object') {
      setError(t('mobile.side.kept', { team: view.pack.fixture[became.kept].name }));
    } else setError(t('mobile.storageFailed'));
  }
  return {
    choose: (sides: Side[]) => void choose(sides),
    error: error && <Banner tone="error" text={error} />,
    question: taking && (
      <TakeSheet
        view={view}
        sides={taking}
        onDone={() => {
          setTaking(null);
          onChosen();
        }}
        onClose={() => setTaking(null)}
      />
    ),
  };
}

/** A button for each choice of who to record, with who records it now on another phone. */
export function SideOptions(props: {
  view: MatchView;
  options: readonly Side[][];
  onChoose: (sides: Side[]) => void;
}) {
  const { view, options, onChoose } = props;
  const { t } = useI18n();
  const { pack, seat } = view;
  const { fixture, mySides } = pack;
  const neutral = mySides.length === 2;

  function labelOf(sides: Side[]): string {
    const [side] = sides as [Side];
    if (sides.length === 1) {
      const team = fixture[side].name;
      return neutral ? team : t('mobile.side.recordFor', { team });
    }
    const other = SIDES.find((of) => !mySides.includes(of));
    return other ? t('mobile.side.cover', { team: fixture[other].name }) : t('mobile.side.both');
  }
  function heldBy(sides: Side[]): string {
    const held = sides.flatMap((side) => {
      const holder = holderOf(pack, seat.deviceId, side);
      if (holder === null) return [];
      const name = holder || t('mobile.sync.someone');
      return sides.length === 1
        ? [t('mobile.side.held', { name })]
        : [t('mobile.side.heldTeam', { name, team: fixture[side].name })];
    });
    return held.join(' ');
  }
  return options.map((sides, i) => {
    const label = labelOf(sides);
    // Standing in for the other team is for when nobody of it is here.
    const covers = sides.some((side) => !mySides.includes(side));
    const held = heldBy(sides);
    return (
      <View key={sides.join()} style={{ gap: 4 }}>
        <Button
          kind={i === 0 && !covers ? 'primary' : 'secondary'}
          label={label}
          accessibilityLabel={[label, held].filter(Boolean).join(', ')}
          onPress={() => onChoose(sides)}
        />
        {held !== '' && (
          // The button says it too.
          <Text kind="small" muted accessible={false} importantForAccessibility="no">
            {held}
          </Text>
        )}
      </View>
    );
  });
}

/** Asks which team is recorded, where nothing can be logged before that is known. */
export function SideChooser(props: { view: MatchView; onChosen: () => void }) {
  const { view, onChosen } = props;
  const { t } = useI18n();
  const { choose, error, question } = useChoose(view, onChosen);
  return (
    <>
      <Text kind="heading" accessibilityRole="header">
        {t('mobile.side.which')}
      </Text>
      {error}
      <SideOptions view={view} options={optionsOf(view)} onChoose={choose} />
      {question}
    </>
  );
}

/** The same choice again, for somebody who made it already. */
export function ChangeSide({ view }: { view: MatchView }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  const { choose, error, question } = useChoose(view, close);
  const options = optionsOf(view);
  if (options.length === 0) return null;
  return (
    <>
      <Button kind="secondary" label={t('mobile.side.change')} onPress={() => setOpen(true)} />
      {open && (
        <SheetSteps>
          {question ?? (
            <Sheet title={t('mobile.side.which')} onClose={close}>
              {error}
              <SideOptions view={view} options={options} onChoose={choose} />
              <Button kind="secondary" label={t('common.cancel')} onPress={close} />
            </Sheet>
          )}
        </SheetSteps>
      )}
    </>
  );
}
