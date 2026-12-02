import { afterEach, assert, expect, it, vi } from 'vitest';
import { createWorkspace } from '../../../Core/Workspace/createWorkspace';
import {
  inspectLabels,
  planLabelImport,
  applyLabelImport,
  defaultLabelImportOptions,
} from '../../../Core/Workspace/Annotations/labels';
import {
  createImportPreview,
  inspectLabelFile,
  type LabelJob,
  type LabelJobResult,
} from './labelExchange';

class PreviewWorker {
  static latest: PreviewWorker;
  constructor() {
    PreviewWorker.latest = this;
  }
  job?: LabelJob;
  onmessage?: (event: { data: LabelJobResult }) => void;
  onerror?: (event: Pick<ErrorEvent, 'message' | 'error'>) => void;
  onmessageerror?: () => void;
  terminate = vi.fn();
  postMessage(job: LabelJob) {
    this.job = job;
  }
  reply(data: LabelJobResult) {
    this.onmessage?.({ data: structuredClone(data) });
  }
}
afterEach(() => vi.unstubAllGlobals());

it('rebinds the worker result to the reviewed main-thread snapshot', async () => {
  vi.stubGlobal('Worker', PreviewWorker);
  const workspace = createWorkspace('Worker fixture', 'mainnet');
  const txid = 'a'.repeat(64);
  const reference = `tx:${txid}`;
  workspace.annotations.entities[reference] = {
    label: 'Previous label',
    note: '',
    icon: '',
    bookmarked: false,
  };
  const inspection = inspectLabels(
    JSON.stringify({ type: 'tx', ref: txid, label: 'A' }),
    workspace.network,
  );
  const options = {
    ...defaultLabelImportOptions(workspace.network),
    existingText: 'replace' as const,
  };
  const pending = createImportPreview(workspace, inspection, options, new AbortController().signal);
  const worker = PreviewWorker.latest;
  expect(worker.job).toEqual({ kind: 'import', workspace, inspection, options });
  const dispatched = structuredClone(worker.job);
  assert(dispatched?.kind === 'import');
  const {
    source: _source,
    next,
    ...plan
  } = planLabelImport(dispatched.workspace, dispatched.inspection, dispatched.options);
  worker.reply({
    kind: 'import',
    plan,
    annotations: next.annotations,
  });
  const result = await pending;
  expect(result.source).toBe(workspace);
  expect(applyLabelImport(workspace, result).annotations.entities[reference].label).toBe('A');
  expect(worker.terminate).toHaveBeenCalledTimes(1);
});

it('terminates cancelled inspection and reports worker/decoding failure safely', async () => {
  vi.stubGlobal('Worker', PreviewWorker);
  const controller = new AbortController(),
    file = new File([''], 'synthetic.jsonl');
  const pending = inspectLabelFile(file, 'mainnet', controller.signal);
  controller.abort(new Error('Cancelled'));
  await expect(pending).rejects.toThrow('Cancelled');
  expect(PreviewWorker.latest.terminate).toHaveBeenCalledTimes(1);
  const decoding = inspectLabelFile(file, 'mainnet', new AbortController().signal);
  const decodingWorker = PreviewWorker.latest;
  decodingWorker.reply({ kind: 'error', error: 'File could not be decoded as UTF-8.' });
  await expect(decoding).rejects.toThrow('UTF-8');
  expect(decodingWorker.terminate).toHaveBeenCalledTimes(1);

  const crash = inspectLabelFile(file, 'mainnet', new AbortController().signal);
  const crashedWorker = PreviewWorker.latest;
  const privateDetail = 'synthetic private workspace label';
  crashedWorker.onerror!({ message: privateDetail, error: new Error(privateDetail) });
  await expect(crash).rejects.toBeInstanceOf(Error);
  await expect(crash).rejects.not.toThrow(privateDetail);
  expect(crashedWorker.terminate).toHaveBeenCalledTimes(1);
});
