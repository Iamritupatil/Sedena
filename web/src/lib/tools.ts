/** The one list of tools Sedena runs on besides its three pillars. */
import type { IconName } from './icons';

export interface ToolItem {
  icon: IconName;
  name: string;
  category: string;
}

/** In homepage order. */
export const tools: ToolItem[] = [
  { icon: 'tirion', name: 'Tirion', category: 'Build & code agent' },
  { icon: 'sonarqube-cloud', name: 'SonarQube Cloud', category: 'Quality gate · 0.0% dup' },
  { icon: 'github', name: 'GitHub', category: 'Pull requests' },
  { icon: 'git', name: 'Git', category: 'Worktrees' },
  { icon: 'nodejs', name: 'Node.js', category: 'Runtime' },
  { icon: 'typescript', name: 'TypeScript', category: 'Language' },
  { icon: 'npm', name: 'npm', category: 'Packages' },
  { icon: 'acta-diurna', name: 'Acta Diurna', category: 'Morning report & courtroom' },
];

/**
 * Some of the tools, in the order given. `categories` swaps in another category for a
 * tool on one page, e.g. { 'acta-diurna': 'Report & courtroom' }.
 */
export function pickTools(
  icons: IconName[],
  categories: Partial<Record<IconName, string>> = {},
): ToolItem[] {
  return icons.flatMap((icon) => {
    const tool = tools.find((item) => item.icon === icon);
    return tool ? [{ ...tool, category: categories[icon] ?? tool.category }] : [];
  });
}
