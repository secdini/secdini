export interface WallTemplate {
  id: string;
  label: string;
  cells: number;
  columns: string;
  rows: string;
  /** Grid areas, when the template is not a plain matrix. */
  areas?: string;
}

/** The wall templates an operator picks between, largest hero first. */
export const WALL_TEMPLATES: WallTemplate[] = [
  { id: '1x1', label: '1', cells: 1, columns: '1fr', rows: '1fr' },
  { id: '2x2', label: '4', cells: 4, columns: 'repeat(2, 1fr)', rows: 'repeat(2, 1fr)' },
  { id: '3x3', label: '9', cells: 9, columns: 'repeat(3, 1fr)', rows: 'repeat(3, 1fr)' },
  { id: '4x4', label: '16', cells: 16, columns: 'repeat(4, 1fr)', rows: 'repeat(4, 1fr)' },
  {
    id: '1+5',
    label: '1+5',
    cells: 6,
    columns: 'repeat(3, 1fr)',
    rows: 'repeat(3, 1fr)',
    areas: '"a a b" "a a c" "d e f"',
  },
  {
    id: '1+7',
    label: '1+7',
    cells: 8,
    columns: 'repeat(4, 1fr)',
    rows: 'repeat(3, 1fr)',
    areas: '"a a a b" "a a a c" "d e f g"',
  },
  {
    id: '2+8',
    label: '2+8',
    cells: 10,
    columns: 'repeat(4, 1fr)',
    rows: 'repeat(4, 1fr)',
    areas: '"a a b b" "a a b b" "c d e f" "g h i j"',
  },
];

const AREA_LETTERS = 'abcdefghijklmnop';

export function templateById(id: string): WallTemplate {
  return WALL_TEMPLATES.find((template) => template.id === id) ?? WALL_TEMPLATES[1]!;
}

export function cellArea(template: WallTemplate, index: number): string | undefined {
  return template.areas ? AREA_LETTERS[index] : undefined;
}
