import type { Rule, Routine } from './routineSchema';
export type { Rule, Routine } from './routineSchema';
export { readLists, changeList } from './api';
export function ruleLabel(rule: Rule) {
  switch (rule.mode) {
    case 'manual':
      return 'Until Next';
    case 'once':
      return 'Once';
    case 'minutes':
      return rule.count + ' min';
    case 'passes':
      return rule.count + (rule.count === 1 ? ' pass' : ' passes');
  }
}

export function appendItems(list: Routine, items: Routine['items'], inheritedRule?: Rule) {
  const keys = new Set(list.items.map(item => item.key));
  for (const item of items) {
    if (keys.has(item.key)) continue;
    keys.add(item.key);
    list.items.push(inheritedRule && !item.rule ? { ...item, rule: inheritedRule } : item);
  }
}
