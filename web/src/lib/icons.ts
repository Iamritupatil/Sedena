/**
 * Every icon the site draws, as viewBox + inner SVG markup, filled with currentColor.
 * Brand logos come from simple-icons, UI icons from Phosphor (regular weight).
 * Render them with src/components/Icon.astro.
 */
import {
  siGit,
  siGithub,
  siNodedotjs,
  siNpm,
  siSonarqubecloud,
  siTypescript,
  type SimpleIcon,
} from 'simple-icons';
import arrowRight from '@phosphor-icons/core/regular/arrow-right.svg?raw';
import arrowUpRight from '@phosphor-icons/core/regular/arrow-up-right.svg?raw';
import moon from '@phosphor-icons/core/regular/moon.svg?raw';
import scroll from '@phosphor-icons/core/regular/scroll.svg?raw';
import sunDim from '@phosphor-icons/core/regular/sun-dim.svg?raw';
import terminalWindow from '@phosphor-icons/core/regular/terminal-window.svg?raw';

export interface IconData {
  viewBox: string;
  /** Markup that goes inside <svg>. */
  body: string;
  /** Human-readable name, e.g. "Node.js". */
  title: string;
}

function fromSimpleIcon(icon: SimpleIcon): IconData {
  return { viewBox: '0 0 24 24', body: `<path d="${icon.path}"/>`, title: icon.title };
}

function fromPhosphor(svg: string, title: string): IconData {
  const viewBox = /viewBox="([^"]+)"/.exec(svg)?.[1];
  const body = /<svg[^>]*>([\s\S]*)<\/svg>/.exec(svg)?.[1];
  if (!viewBox || !body) throw new Error(`Unexpected Phosphor SVG for "${title}"`);
  return { viewBox, body: body.trim(), title };
}

export const icons = {
  github: fromSimpleIcon(siGithub),
  git: fromSimpleIcon(siGit),
  nodejs: fromSimpleIcon(siNodedotjs),
  typescript: fromSimpleIcon(siTypescript),
  npm: fromSimpleIcon(siNpm),
  'acta-diurna': fromPhosphor(scroll, 'Acta Diurna'),
  tirion: fromPhosphor(terminalWindow, 'Tirion'),
  'sonarqube-cloud': fromSimpleIcon(siSonarqubecloud),
  'arrow-right': fromPhosphor(arrowRight, 'Arrow right'),
  'arrow-up-right': fromPhosphor(arrowUpRight, 'Arrow up right'),
  moon: fromPhosphor(moon, 'Moon'),
  'sun-dim': fromPhosphor(sunDim, 'Sun'),
} satisfies Record<string, IconData>;

export type IconName = keyof typeof icons;

export const brandIconNames = [
  'github',
  'git',
  'nodejs',
  'typescript',
  'npm',
  'acta-diurna',
  'tirion',
  'sonarqube-cloud',
] as const satisfies readonly IconName[];

/** Brand icon for a tool name as written in src/data ("Node.js", "GitHub", ...), if there is one. */
export function iconForTool(toolName: string): IconName | undefined {
  const wanted = toolName.trim().toLowerCase();
  return brandIconNames.find((name) => icons[name].title.toLowerCase() === wanted);
}
