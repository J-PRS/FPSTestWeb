// Uncapped microtask-grade yield - setTimeout(0) clamps to 4ms after five
// nested rounds, which doubles long time-sliced work for no reason. The
// queue matters: concurrent callers each post one wakeup, and FIFO delivery
// must settle every waiter instead of the newest one overwriting the rest.
const chan = new MessageChannel();
const waiters: (() => void)[] = [];
chan.port1.addEventListener('message', (): void => { waiters.shift()?.(); });
chan.port1.start();

export function microYield(): Promise<void> {
  return new Promise<void>((resolve): void => {
    waiters.push(resolve);
    chan.port2.postMessage(0);
  });
}
