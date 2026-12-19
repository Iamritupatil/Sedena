/** The one list of tools Sedena runs on besides its three pillars. */
import type { IconName } from './icons';

export interface ToolItem {
  icon: IconName;
  name: string;
  category: string;
}

/** In homepage order. */
export const tools: ToolItem[] = [
  { icon: 'github', name: 'GitHub', category: 'Pull requests' },
  { icon: 'git', name: 'Git', category: 'Worktrees' },
  { icon: 'nodejs', name: 'Node.js', category: 'Runtime' },
  { icon: 'typescript', name: 'TypeScript', category: 'Language' },
  { icon: 'npm', name: 'npm', category: 'Packages' },
  { icon: 'telegram', name: 'Telegram', category: 'Morning report' },
];

/**
 * Some of the tools, in the order given. `categories` swaps in another category for a
 * tool on one page, e.g. { telegram: 'Report' }.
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
