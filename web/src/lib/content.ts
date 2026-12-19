/** Typed access to the page text in src/data. */
import agentsData from '../data/agents.json';
import nightsData from '../data/nights.json';

export type Agent = (typeof agentsData)[number];
export type Night = (typeof nightsData)[number];

export const agents: Agent[] = agentsData;
export const nights: Night[] = nightsData;

export interface NightDetail {
  numbers: { label: string; value: string }[];
  steps: { name: string; description: string; tool: string }[];
  shift: { before: string; after: string }[];
  results: { value: string; label: string }[];
}

/** The array fields of a night, as named objects. */
export function nightDetail(night: Night): NightDetail {
  return {
    numbers: night.numbers.map(([label = '', value = '']) => ({ label, value })),
    steps: night.steps.map(([name = '', description = '', tool = '']) => ({
      name,
      description,
      tool,
    })),
    shift: night.shift.map(([before = '', after = '']) => ({ before, after })),
    results: night.results.map(([value = '', label = '']) => ({ value, label })),
  };
}

export interface AgentDetail {
  stats: { value: string; label: string }[];
  shift: { before: string; after: string }[];
  how: { when: string; name: string; text: string }[];
  get: { title: string; text: string }[];
  tools: { name: string; role: string }[];
}

/** The array fields of an agent, as named objects. */
export function agentDetail(agent: Agent): AgentDetail {
  return {
    stats: agent.stats.map(([value = '', label = '']) => ({ value, label })),
    shift: agent.shift.map(([before = '', after = '']) => ({ before, after })),
    how: agent.how.map(([when = '', name = '', text = '']) => ({ when, name, text })),
    get: agent.get.map(([title = '', text = '']) => ({ title, text })),
    tools: agent.tools.map(([name = '', role = '']) => ({ name, role })),
  };
}

/** The night after this one; after the last night, the first. */
export function nextNight(night: Night): Night {
  const index = nights.findIndex((item) => item.slug === night.slug);
  return nights[(index + 1) % nights.length] ?? night;
}

/** 1 -> "01". */
export function twoDigits(value: number): string {
  return String(value).padStart(2, '0');
}
