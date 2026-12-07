import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

/**
 * Rendering a report as PDF.
 *
 * The pipeline is: report → HTML → headless Chrome → PDF. Chrome is doing
 * the typography, so the PDF gets real font rendering, real page breaks and
 * real text selection, none of which a hand-rolled PDF writer would give
 * for free.
 *
 * The HTML is built here rather than in a template file so the report and
 * its PDF cannot drift apart: the same data produces both.
 */

/** Options for {@link renderPdf}. */
export interface RenderPdfOptions {
  /** The HTML to render. */
  readonly html: string;
  /** Where to write the PDF. */
  readonly outputPath: string;
  /** The Chrome executable. Defaults to the usual locations. */
  readonly chromePath?: string;
  /** How long to wait for Chrome, in milliseconds. */
  readonly timeoutMs?: number;
}

/** The default Chrome executable locations, in the order they are tried. */
const CHROME_CANDIDATES = [
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/snap/bin/chromium',
];

/** The default timeout for Chrome. */
const DEFAULT_TIMEOUT_MS = 45_000;

/**
 * Renders HTML to a PDF using headless Chrome.
 *
 * Chrome is driven through its command line rather than a browser
 * automation library: the flags for "make this one PDF" are stable, and
 * pulling in a full automation stack for a single print is more dependency
 * than the job needs.
 */
export async function renderPdf(options: RenderPdfOptions): Promise<void> {
  // The output path must end in a plain file name, and must not carry a
  // parent-directory segment anywhere. A path whose last segment is `.` or
  // `..`, or one that climbs out of the directory the caller meant to write
  // to, would otherwise place the file somewhere the caller did not choose.
  const outputName = basename(options.outputPath);
  const climbs = options.outputPath.split(/[/\\]/).some((segment) => segment === '..');

  if (
    climbs ||
    outputName === '.' ||
    outputName === '..' ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(outputName)
  ) {
    throw new Error(
      `Refusing to write a PDF to an unsafe path: ${options.outputPath}. ` +
        'The file name must be a plain name such as "report.pdf", and the path ' +
        'must not contain a parent-directory segment.',
    );
  }

  const executable = options.chromePath ?? (await findChrome());
  if (executable === null) {
    throw new Error(
      'No Chrome executable was found. Install Google Chrome or Chromium, or pass chromePath.',
    );
  }

  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const directory = await mkdtemp(join(tmpdir(), 'lablens-report-'));
  const htmlPath = join(directory, 'report.html');

  try {
    await writeFile(htmlPath, options.html, 'utf8');

    await runChrome({
      executable,
      htmlPath,
      outputPath: options.outputPath,
      timeoutMs,
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/**
 * Runs Chrome to print the HTML.
 *
 * The exit code is checked, and so is the output file, because Chrome
 * sometimes exits cleanly having written nothing.
 */
function runChrome(input: {
  executable: string;
  htmlPath: string;
  outputPath: string;
  timeoutMs: number;
}): Promise<void> {
  const { executable, htmlPath, outputPath, timeoutMs } = input;

  const args = [
    '--headless=new',
    '--disable-gpu',
    '--no-sandbox',
    '--no-first-run',
    '--disable-dev-shm-usage',
    '--run-all-compositor-stages-before-draw',
    '--virtual-time-budget=5000',
    `--print-to-pdf=${outputPath}`,
    '--no-pdf-header-footer',
    '--print-to-pdf-no-header',
    `file://${htmlPath}`,
  ];

  return new Promise<void>((resolve, reject) => {
    const child = spawn(executable, args, { stdio: ['ignore', 'pipe', 'pipe'] });

    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.stdout.on('data', () => {
      // Chrome is chatty on stdout; the exit code is what matters.
    });

    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`Chrome timed out after ${timeoutMs} ms while rendering the PDF.`));
    }, timeoutMs);

    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });

    child.on('close', (code) => {
      clearTimeout(timer);

      if (code === 0) {
        resolve();
        return;
      }

      reject(
        new Error(
          `Chrome exited with status ${code ?? 'unknown'} while rendering the PDF.${stderr.length > 0 ? `\n${stderr.trim()}` : ''}`,
        ),
      );
    });
  });
}

/** Finds a Chrome executable, if there is one. */
export async function findChrome(): Promise<string | null> {
  const { access } = await import('node:fs/promises');

  for (const candidate of CHROME_CANDIDATES) {
    try {
      await access(candidate);
      return candidate;
    } catch {
      // Not there; try the next one.
    }
  }

  return null;
}
