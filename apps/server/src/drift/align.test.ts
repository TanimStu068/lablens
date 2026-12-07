import { describe, expect, it } from 'vitest';
import { align } from './align.js';

describe('align', () => {
  it('aligns two identical sequences as all matches', () => {
    const alignment = align(['docker build -t app .'], ['docker build -t app .']);

    expect(alignment.rows).toHaveLength(1);
    expect(alignment.rows[0]?.op).toBe('match');
    expect(alignment.score).toBe(1);
    expect(alignment.firstDivergenceIndex).toBeNull();
  });

  it('reports a gap when the student ran nothing', () => {
    const alignment = align([], ['docker build -t app .']);

    expect(alignment.rows[0]?.op).toBe('gap');
    expect(alignment.score).toBe(0);
    expect(alignment.firstDivergenceIndex).toBe(0);
  });

  it('reports an extra when the student ran something unrelated', () => {
    const alignment = align(['sudo apt-get install postgresql'], ['docker build -t app .']);

    expect(alignment.rows.some((row) => row.op === 'extra')).toBe(true);
  });

  it('matches a command that is spelled differently', () => {
    const alignment = align(
      ['docker run -p 3000:3000 --name my-app -d lablens/app:1.0'],
      ['docker run -d --name lablens-app -p 3000:3000 lablens/app:1.0'],
    );

    expect(alignment.rows[0]?.op).toBe('match');
  });

  it('recognises a reordering as a match rather than a divergence', () => {
    // A *partial* reordering: the middle command moved to the front. Unlike a
    // complete reversal, a monotonic alignment can express this, because the
    // commands never cross over one another.
    const alignment = align(
      ['docker build -t lablens/app:1.0 .', 'cat > Dockerfile', 'docker run -d app'],
      ['cat > Dockerfile', 'docker build -t lablens/app:1.0 .', 'docker run -d app'],
    );

    const matches = alignment.rows.filter((row) => row.op === 'match');
    expect(matches.length).toBeGreaterThanOrEqual(2);
  });

  it('pairs a reordered command with the right reference command', () => {
    const alignment = align(
      ['docker build -t lablens/app:1.0 .', 'cat > Dockerfile', 'docker run -d app'],
      ['cat > Dockerfile', 'docker build -t lablens/app:1.0 .', 'docker run -d app'],
    );

    // The command that was not moved keeps its pairing.
    const runRow = alignment.rows.find((row) => row.reference?.original.includes('docker run'));
    expect(runRow?.student?.original).toBe('docker run -d app');
    expect(runRow?.op).toBe('match');
  });

  it('cannot match both commands of a complete reversal', () => {
    // A monotonic alignment cannot cross the two sequences, so a total
    // reversal can never match both commands. This is a property of the
    // algorithm, not a defect: the step-level analysis detects the
    // reordering from the order the student actually ran things in.
    const alignment = align(
      ['docker build -t lablens/app:1.0 .', 'cat > Dockerfile'],
      ['cat > Dockerfile', 'docker build -t lablens/app:1.0 .'],
    );

    const matches = alignment.rows.filter((row) => row.op === 'match');
    expect(matches).toHaveLength(1);
  });

  it('finds the first divergence when a command differs', () => {
    const alignment = align(
      ['docker build -t app .', 'sudo apt install postgres'],
      ['docker build -t app .', 'docker run -d app'],
    );

    expect(alignment.firstDivergenceIndex).toBe(1);
  });

  it('has no divergence when everything matched', () => {
    const alignment = align(
      ['docker build -t app .', 'docker run -d app'],
      ['docker build -t app .', 'docker run -d app'],
    );

    expect(alignment.firstDivergenceIndex).toBeNull();
  });

  it('scores a partial match by the fraction that matched', () => {
    const alignment = align(
      ['docker build -t app .'],
      ['docker build -t app .', 'docker run -d app'],
    );

    expect(alignment.score).toBeCloseTo(0.5, 5);
  });

  it('handles two empty sequences', () => {
    const alignment = align([], []);

    expect(alignment.rows).toHaveLength(0);
    expect(alignment.score).toBe(1);
    expect(alignment.firstDivergenceIndex).toBeNull();
  });

  it('records the student index of each matched command', () => {
    const alignment = align(
      ['cat > Dockerfile', 'docker build -t app .'],
      ['cat > Dockerfile', 'docker build -t app .'],
    );

    const buildRow = alignment.rows.find((row) => row.reference?.original.includes('docker build'));
    expect(buildRow?.studentIndex).toBe(1);
    expect(buildRow?.referenceIndex).toBe(1);
  });

  it('does not match two commands that do different things', () => {
    const alignment = align(['docker build -t app .'], ['docker push lablens/app:1.0']);

    expect(alignment.rows[0]?.op).not.toBe('match');
  });

  it('does not match a command against one with a different port', () => {
    const alignment = align(['docker run -d -p 8080:8080 app'], ['docker run -d -p 3000:3000 app']);

    expect(alignment.rows[0]?.op).not.toBe('match');
  });
});
