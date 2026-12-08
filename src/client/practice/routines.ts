import type { Rule } from './routineSchema';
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
