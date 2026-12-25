// 用户自己的文件，换版日期写两位负责人都同意的那天，隔离到哪天也跟着算到那天。演示案例的日期是定好的。
export function dated(plan, day) {
  if (!plan?.changes?.length || plan.id === 'RES-SYN-001') return plan;
  const late = (at) => (at && at < day ? day : at);
  return {
    ...plan, hold: plan.hold && { ...plan.hold, to: late(plan.hold.to) },
    changes: plan.changes.map((item) => (item.path === 'revision_date' ? { ...item, to: late(item.to) } : item)),
  };
}
