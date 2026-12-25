const replies = {
  '控制计划': {
    document_id: 'CP-AXLE-SYN', revision: 'B', status: '已批准', revision_date: '2024-02-03',
    process_steps: ['WELD-10', 'CLEAN-20', 'ASSEMBLE-30', 'INSPECT-40'],
    rows: { document_id: 1, revision: 3, status: 4, revision_date: 5, process_steps: 6 },
    items: [{
      process_step_id: 'WELD-10', control_id: 'CTRL-SPATTER-SEAT', characteristic_id: 'CTQ-NUT-SEAT-SPATTER', target: '0', minimum: '0',
      maximum: '0', unit: 'visible_particle', control_method: '100%目视检查', frequency: '每件', reaction_plan: '隔离、清除焊渣、复检；损伤时升级评审', row: 8,
    }],
  },
  SOP: {
    document_id: 'SOP-AXLE-SYN', revision: 'A', status: '已批准', revision_date: '2024-01-10', process_steps: ['WELD-10'],
    rows: { document_id: 1, revision: 3, status: 4, revision_date: 5, process_steps: 6 },
    items: [{ process_step_id: 'WELD-10', characteristic_id: 'CTQ-NUT-SEAT-SPATTER', target: '0', minimum: '0', maximum: '1', unit: 'visible_particle', row: 8 }],
  },
};

export function createMockLlm({ fail = false, extract = (label) => replies[label], read = () => null } = {}) {
  const calls = [];
  async function* stream(messages) {
    calls.push(messages);
    if (fail) throw new Error('豆包没有按时回复');
    const [{ content: system }] = messages;
    const label = /这一份是(.+?)，/.exec(system)?.[1];
    const reading = system.startsWith('把质检人员的一句提问读成') ? read(messages.at(-1).content) : null;
    const data = label ? extract(label) ?? {} : reading;
    const text = data ? `\`\`\`json\n${JSON.stringify(data)}\n\`\`\`` : '豆包的回答。';
    for (let i = 0; i < text.length; i += 40) yield text.slice(i, i + 40);
  }
  return {
    calls,
    stream,
    async complete(messages) {
      let text = '';
      for await (const part of stream(messages)) text += part;
      return text;
    },
    status: async () => ({ llm: !fail, model: fail ? null : 'doubao-test' }),
  };
}
