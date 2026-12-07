import { describe, expect, it } from 'vitest';
import {
  dateInputToIso,
  escapeCsvField,
  isoToDateInput,
  needsAttention,
  NEEDS_HELP_LABELS,
  slugify,
  toCsv,
} from './analytics.js';

/** The instructor analytics helpers' tests. */

describe('escapeCsvField', () => {
  it('leaves a plain field alone', () => {
    expect(escapeCsvField('nginx')).toBe('nginx');
  });

  it('writes a number as text', () => {
    expect(escapeCsvField(42)).toBe('42');
  });

  it('writes a missing value as an empty field', () => {
    expect(escapeCsvField(null)).toBe('');
    expect(escapeCsvField(undefined)).toBe('');
  });

  it('quotes a field that contains a comma', () => {
    expect(escapeCsvField('a,b')).toBe('"a,b"');
  });

  it('doubles the quotes inside a quoted field', () => {
    expect(escapeCsvField('say "hi"')).toBe('"say ""hi"""');
  });

  it('quotes a field that contains a newline', () => {
    expect(escapeCsvField('line one\nline two')).toBe('"line one\nline two"');
  });
});

describe('toCsv', () => {
  it('writes a header row and the data rows', () => {
    const csv = toCsv(
      ['Student', 'Score'],
      [
        ['alice', 12],
        ['bob', 80],
      ],
    );

    expect(csv).toBe('Student,Score\nalice,12\nbob,80\n');
  });

  it('writes only the header when there are no rows', () => {
    expect(toCsv(['A', 'B'], [])).toBe('A,B\n');
  });

  it('keeps a quoted field on one line', () => {
    const csv = toCsv(['Command'], [['docker run, --rm']]);

    expect(csv).toBe('Command\n"docker run, --rm"\n');
  });
});

describe('dateInputToIso', () => {
  it('turns a date into the start of that day', () => {
    const iso = dateInputToIso('2024-03-15');

    expect(iso).toBeDefined();
    expect(new Date(iso as string).getHours()).toBe(0);
    expect(new Date(iso as string).getDate()).toBe(15);
  });

  it('turns a date into the end of that day when asked', () => {
    const iso = dateInputToIso('2024-03-15', true);

    expect(iso).toBeDefined();
    expect(new Date(iso as string).getHours()).toBe(23);
    expect(new Date(iso as string).getMinutes()).toBe(59);
  });

  it('returns undefined for an empty value', () => {
    expect(dateInputToIso('')).toBeUndefined();
    expect(dateInputToIso('   ')).toBeUndefined();
  });

  it('returns undefined for an unparseable value', () => {
    expect(dateInputToIso('not-a-date')).toBeUndefined();
  });
});

describe('isoToDateInput', () => {
  it('round-trips a date input', () => {
    expect(isoToDateInput(dateInputToIso('2024-03-15'))).toBe('2024-03-15');
  });

  it('returns an empty string for a missing instant', () => {
    expect(isoToDateInput(undefined)).toBe('');
    expect(isoToDateInput('')).toBe('');
  });
});

describe('needsAttention', () => {
  it('treats stuck and critical as needing attention', () => {
    expect(needsAttention('stuck')).toBe(true);
    expect(needsAttention('critical')).toBe(true);
  });

  it('leaves ok and watch alone', () => {
    expect(needsAttention('ok')).toBe(false);
    expect(needsAttention('watch')).toBe(false);
  });
});

describe('NEEDS_HELP_LABELS', () => {
  it('names every band', () => {
    expect(Object.keys(NEEDS_HELP_LABELS).sort()).toEqual(['critical', 'ok', 'stuck', 'watch']);
  });
});

describe('slugify', () => {
  it('turns a lab id into a file-name-safe slug', () => {
    expect(slugify('deploy-container-behind-nginx')).toBe('deploy-container-behind-nginx');
  });

  it('replaces runs of punctuation with a single dash', () => {
    expect(slugify('Lab #1: Deploy!')).toBe('lab-1-deploy');
  });

  it('falls back to "lab" when nothing is left', () => {
    expect(slugify('!!!')).toBe('lab');
  });
});
