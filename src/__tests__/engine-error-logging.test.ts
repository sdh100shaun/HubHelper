import { PolicyEngine } from '../policy/engine.js';
import { EvaluatorError } from '../policy/errors.js';
import { evaluatorRegistry } from '../policy/evaluator-registry.js';
import type { Evaluator } from '../policy/types.js';
import { setDebugMode } from '../utils/debug.js';

describe('PolicyEngine evaluation failure logging', () => {
  const originalDebugEnv = process.env.HUBHELPER_DEBUG;
  let logError: jest.SpyInstance;

  beforeEach(() => {
    delete process.env.HUBHELPER_DEBUG;
    logError = jest.spyOn(console, 'error').mockImplementation();
    const failure = new Error('evaluator exploded');
    failure.stack = 'Error: evaluator exploded\n    at /install/path/evaluator.js:1:1';
    jest.spyOn(evaluatorRegistry, 'get').mockReturnValue({
      validateParameters: () => undefined,
      evaluate: () => Promise.reject(failure),
    } as unknown as Evaluator);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    setDebugMode(false);
    if (originalDebugEnv === undefined) delete process.env.HUBHELPER_DEBUG;
    else process.env.HUBHELPER_DEBUG = originalDebugEnv;
  });

  const evaluate = async () => {
    const engine = new PolicyEngine();
    await engine.loadPolicy('policies/branch-protection.yaml');
    return engine.evaluate([], [], []);
  };
  const logged = () => logError.mock.calls.flat().join(' ');

  it('logs the message without the stack trace and raises an EvaluatorError', async () => {
    await expect(evaluate()).rejects.toBeInstanceOf(EvaluatorError);
    expect(logged()).toContain('Error evaluating control HH-GH-021: evaluator exploded');
    expect(logged()).not.toContain('/install/path');
  });

  it('logs the stack trace in debug mode', async () => {
    setDebugMode(true);
    await expect(evaluate()).rejects.toBeInstanceOf(EvaluatorError);
    expect(logged()).toContain('/install/path/evaluator.js');
  });
});
