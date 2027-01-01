export type PerspectiveKind = 'angle' | 'lens' | 'tension';

export const NEWS_REF = 'news';

export interface NewsSource {
  outlet: string;
  title: string;
  url: string;
  date: string;
}

export function isNews(perspective: Perspective): boolean {
  return perspective.kind === 'tension' && perspective.ref === NEWS_REF;
}

export function parseNewsSources(column: string | null): NewsSource[] {
  return column ? (JSON.parse(column) as NewsSource[]) : [];
}

export interface Perspective {
  kind: PerspectiveKind;
  /** Angle file path, lens id, or tension row id. */
  ref: string;
  /** One line stating the point of view this post is written from. */
  summary: string;
  /** Concrete, checkable facts backing it. Never empty. */
  evidence: string[];
  /** Constraints carried down from the source, e.g. a campaign's rules. */
  guardrails: string[];
  sources?: NewsSource[];
}

export interface Rejection {
  rung: PerspectiveKind;
  candidate: string;
  reason: string;
}

export type SelectionResult =
  | { outcome: PerspectiveKind; perspective: Perspective; rejected: Rejection[] }
  | { outcome: 'stop'; rejected: Rejection[] };
