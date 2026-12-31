// The match of `two-teams` without the app: another phone of ours plays the home side, in the
// steps of the flow and with the same requests to run-e2e.mjs. It proves all but the screens.
import assert from 'node:assert/strict';
import { openPhone } from './away-phone.mjs';
import { REFEREE } from './seed.mjs';

const isScore = (home, away) => (match) => match.score.home === home && match.score.away === away;
const has = (role) => (match) => match.signOffs.some((s) => s.role === role);

/** `tell` asks for an action, as `tell.js` does. `say` hears of each step before it is taken. */
export async function playHome(match, tell, say) {
  const { orgId, fixtureId, homeApi: api } = match;
  const phone = await openPhone({ api, orgId, fixtureId, side: 'home' });
  let doing = '';
  const step = (what) => say((doing = what));
  try {
    step('the lineup');
    const { pack } = await phone.look();
    const [striker, keeper, bench] = [9, 1, 14].map((shirt) =>
      pack.squads.home.find(({ shirtNumber }) => shirtNumber === shirt),
    );
    await phone.join();
    await phone.act({
      kind: 'lineup',
      teamId: pack.fixture.home.id,
      entries: [striker, keeper, bench].map(({ playerId, shirtNumber, position }) => ({
        ...{ playerId, shirtNumber, position },
        starter: playerId !== bench.playerId,
      })),
    });
    step('the first half, and a goal');
    await phone.clock('start');
    await phone.log('goal', striker.playerId);
    await tell('away-joins');
    await tell('away-scores');
    step('the goal of the away side arrives');
    await phone.until('1-1', isScore(1, 1));
    // Their lineup came after this phone had fetched the match, and news of it has no names.
    const names = async () => (await phone.look()).pack.squads.away.map(({ name }) => name);
    assert.deepEqual(await names(), []);
    await phone.load();
    assert.deepEqual((await names()).sort(), ['Rudo Example', 'Tapiwa Trial', 'Tendai Sample']);

    step('half time');
    await phone.clock('end');
    await tell('away-loses-signal');
    step('the second half, and a goal that will be flagged');
    await phone.clock('start');
    const wrong = await phone.log('goal', striker.playerId);
    await tell('away-plays-alone');

    step('full time');
    await phone.clock('end');
    await phone.act({ kind: 'finish' });
    const { match: over } = await phone.look();
    assert.deepEqual(
      [over.official, over.record.verification],
      [{ home: 2, away: 1 }, 'provisional'],
    );
    await tell('check-provisional');

    await tell('away-finds-signal');
    step('what the away side recorded without a signal arrives');
    await phone.until('2-2', isScore(2, 2));
    await tell('away-flags');
    step('the flag arrives, and the goal goes');
    const isFlagged = ({ flags }) =>
      flags.some((f) => f.outcome === 'open' && f.about?.opId === wrong);
    await phone.until('the flag', isFlagged);
    await phone.act({ kind: 'void', eventOpId: wrong });
    await phone.act({ kind: 'done', side: 'home' });
    await tell('away-done');

    step('the referee and the home side sign');
    const isReady = ({ done, record }) => done.length === 2 && record.hash !== null;
    const { pack: last } = await phone.until('both sides to have entered everything', isReady);
    assert.deepEqual(last.officials, [{ role: 'REFEREE', name: REFEREE }]);
    await phone.refereeSign(last.officials[0].name);
    await phone.sign();
    await tell('away-signs');
    step('the signature of the away side arrives');
    const { match: end } = await phone.until('that signature', has('AWAY_TEAM'));
    assert.equal(end.record.verification, 'confirmed');
    assert.deepEqual(end.score, { home: 1, away: 2 });
    await tell('check-result');
  } catch (err) {
    const how = await phone.describe().catch((why) => `unknown: ${why.message}`);
    err.message = `${doing}: ${err.message}\nhome phone: ${how}`;
    throw err;
  } finally {
    phone.close();
  }
}
