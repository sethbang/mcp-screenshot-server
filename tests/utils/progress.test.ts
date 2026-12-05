import { describe, it, expect } from 'vitest';
import { makeProgress } from '../../src/utils/progress.js';
import { makeCtx } from '../helpers/ctx.js';

describe('makeProgress', () => {
  it('sends notifications/progress with the exact params when a token is present', () => {
    const { ctx, notify } = makeCtx({ progressToken: 'tok-1' });
    const progress = makeProgress(ctx, 5);

    progress(2, 'navigating');

    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith({
      method: 'notifications/progress',
      params: { progressToken: 'tok-1', progress: 2, total: 5, message: 'navigating' },
    });
  });

  it('supports numeric tokens, including 0', () => {
    const { ctx, notify } = makeCtx({ progressToken: 0 });
    makeProgress(ctx, 3)(1, 'x');
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('does nothing when no progressToken is set', () => {
    const { ctx, notify } = makeCtx();
    makeProgress(ctx, 5)(1, 'launching');
    expect(notify).not.toHaveBeenCalled();
  });

  it('swallows notify rejections', async () => {
    const { ctx, notify } = makeCtx({ progressToken: 't' });
    notify.mockRejectedValue(new Error('transport closed'));
    const progress = makeProgress(ctx, 5);

    expect(() => progress(1, 'x')).not.toThrow();
    await new Promise(r => setImmediate(r)); // would surface an unhandled rejection
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('swallows synchronous notify throws', () => {
    const { ctx, notify } = makeCtx({ progressToken: 't' });
    notify.mockImplementation(() => { throw new Error('boom'); });
    expect(() => makeProgress(ctx, 5)(1, 'x')).not.toThrow();
  });
});
