const round = (ms) => Math.round(ms * 10) / 10;

// 记下核对的每一步由谁做、用了多久、得到什么，页面上的运行记录就是它。
export function createTrace(steps = []) {
  const list = [...steps];
  return {
    list,
    add(step) {
      list.push(step);
    },
    async run(name, work, describe) {
      const start = performance.now();
      const result = await work();
      list.push({ name, by: 'code', ms: round(performance.now() - start), result: describe(result) });
      return result;
    },
  };
}

export const since = (start) => round(performance.now() - start);
