import { Logger } from '@nestjs/common';
import type { AppConfig } from '../config';
import type { RedisService } from '../redis.service';
import { LivePublisher, MAX_WAITING, parseChange } from './live-publisher.service';

const config = { QUEUE_PREFIX: 'ss-unit' } as AppConfig;
const publisher = (publish: jest.Mock) =>
  new LivePublisher(config, { publish } as unknown as RedisService);
const settle = () => new Promise((r) => setImmediate(r));

describe('LivePublisher', () => {
  let warn: jest.SpyInstance;
  beforeEach(() => (warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation()));
  afterEach(() => jest.restoreAllMocks());

  it('publishes on the channel of this installation what parseChange reads', () => {
    const publish = jest.fn().mockResolvedValue(1);
    publisher(publish).changed('org', 'fixture');
    const [channel, text] = publish.mock.calls[0] as [string, string];
    expect(channel).toBe('ss-unit:live');
    expect(parseChange(text)).toEqual({ orgId: 'org', fixtureId: 'fixture' });
  });

  it('neither throws nor leaves a rejection when Redis fails, and warns once', async () => {
    const unhandled = jest.fn();
    process.on('unhandledRejection', unhandled);
    const failing = [
      jest.fn().mockRejectedValue(new Error('down')),
      jest.fn(() => {
        throw new Error('closed');
      }),
    ];
    for (const publish of failing) {
      warn.mockClear();
      const p = publisher(publish);
      p.changed('o', 'f');
      p.changed('o', 'f');
      await settle();
      expect(publish).toHaveBeenCalledTimes(2);
      expect(warn).toHaveBeenCalledTimes(1);
    }
    process.off('unhandledRejection', unhandled);
    expect(unhandled).not.toHaveBeenCalled();
  });

  it('keeps no endless queue when Redis never answers', async () => {
    const answers: (() => void)[] = [];
    const publish = jest.fn(() => new Promise<void>((resolve) => answers.push(resolve)));
    const p = publisher(publish);
    for (let i = 0; i < MAX_WAITING + 5; i++) p.changed('o', 'f');
    expect(publish).toHaveBeenCalledTimes(MAX_WAITING);
    answers.forEach((answer) => answer());
    await settle();
    p.changed('o', 'f');
    expect(publish).toHaveBeenCalledTimes(MAX_WAITING + 1);
  });
});

describe('parseChange', () => {
  it.each(['', '{', 'null', '1', '[]', '{}', '{"orgId":"o"}', '{"orgId":"o","fixtureId":1}'])(
    'gives null for %s',
    (text) => expect(parseChange(text)).toBeNull(),
  );
});
