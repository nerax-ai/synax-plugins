import type { DecisionAnswer, DecisionFailure, DecisionInput, DecisionQuestion, DecisionResponse } from '@synax-ai/sdk';

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown): v is string => typeof v === 'string' && !!v.trim() && v.length <= 4096;
const probability = (v: unknown): v is number => typeof v === 'number' && v >= 0 && v <= 1;
const count = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;
const validKey = (v: string) => text(v) && v.length <= 256 && !['__proto__', 'constructor', 'prototype'].includes(v);
const invalid = (): never => {
  throw new TypeError('Invalid System One payload');
};

function encodeQuestion(q: DecisionQuestion) {
  if (!q || !text(q.instructions)) return invalid();
  if (q.type === 'boolean') return { type: 'noul', instructions: q.instructions };
  if (q.type === 'choice' && record(q.criteria)) {
    const ids = Object.keys(q.criteria);
    if (ids.length && ids.length <= 128 && ids.every((id) => validKey(id) && text(q.criteria[id]))) {
      return { type: q.type, instructions: q.instructions, criteria: q.criteria };
    }
  }
  if (
    q.type === 'score' &&
    Array.isArray(q.criteria) &&
    q.criteria.length &&
    q.criteria.length <= 10 &&
    Array.from(q.criteria).every(text)
  )
    return { type: q.type, instructions: q.instructions, criteria: q.criteria };
  return invalid();
}

export function encode({ model, state, questions }: DecisionInput) {
  if (!text(model) || !(typeof state === 'string' || record(state) || Array.isArray(state)) || !record(questions))
    return invalid();
  const entries = Object.entries(questions);
  if (!entries.length || entries.length > 128) return invalid();
  return JSON.stringify({
    model,
    state,
    questions: Object.fromEntries(
      entries.map(([id, q]) => {
        if (!validKey(id)) return invalid();
        return [id, encodeQuestion(q)];
      }),
    ),
  });
}

function distribution(value: unknown, ids: string[]): Record<string, number> {
  if (!record(value) || Object.keys(value).length !== ids.length) return invalid();
  let sum = 0;
  for (const id of ids) {
    const p = value[id];
    if (!Object.hasOwn(value, id) || !probability(p)) return invalid();
    sum += p;
  }
  if (Math.abs(1 - sum) > 0.01) return invalid();
  return value as Record<string, number>;
}

function readAnswer(q: DecisionQuestion, a: Record<string, unknown>): DecisionAnswer {
  const { confidence, answer_confidence: calibrated } = a;
  if (calibrated !== undefined && !probability(calibrated)) return invalid();
  const extra = calibrated === undefined ? {} : { answerConfidence: calibrated };
  if (q.type === 'boolean') {
    if (a.type !== 'noul' || !probability(a.noul) || (confidence !== undefined && !probability(confidence)))
      return invalid();
    return {
      type: 'boolean',
      value: a.noul > 0.5,
      probabilities: { true: a.noul, false: 1 - a.noul },
      ...(confidence === undefined ? {} : { confidence }),
      ...extra,
    };
  }
  if (a.type !== q.type || !probability(confidence)) return invalid();
  const ids = Object.keys(q.criteria);
  const probabilities = distribution(a.probabilities, ids);
  if (q.type === 'choice') {
    if (
      typeof a.choice !== 'string' ||
      !Object.hasOwn(probabilities, a.choice) ||
      probabilities[a.choice] !== Math.max(...Object.values(probabilities))
    )
      return invalid();
    return { type: 'choice', value: a.choice, probabilities, confidence, ...extra };
  }
  const legend = a.legend;
  if (
    legend !== undefined &&
    (!record(legend) ||
      Object.keys(legend).length !== ids.length ||
      q.criteria.some((level, index) => legend[index] !== level))
  )
    return invalid();
  const expected = ids.reduce((sum, id) => sum + Number(id) * probabilities[id], 0);
  if (
    typeof a.score !== 'number' ||
    !Number.isFinite(a.score) ||
    a.score < 0 ||
    a.score > ids.length - 1 ||
    Math.abs(expected - a.score) > 0.02
  )
    return invalid();
  return { type: 'score', value: a.score, probabilities, confidence, ...extra };
}

export function decode(
  data: unknown,
  model: string,
  questions: DecisionInput['questions'],
): DecisionResponse | DecisionFailure {
  if (
    !record(data) ||
    data.model !== model ||
    !record(data.answers) ||
    Object.keys(data.answers).length !== Object.keys(questions).length
  )
    return invalid();
  const usage = data.usage;
  if (
    usage !== undefined &&
    (!record(usage) ||
      usage.truncated ||
      usage.state_tokens_dropped ||
      (Array.isArray(usage.truncated_questions) && usage.truncated_questions.length))
  )
    return invalid();
  if (data.abstain || data.unbound || data.low_confidence || data.route === 'review') {
    return { status: 'unavailable', reason: 'low_confidence' };
  }
  const answers: Record<string, DecisionAnswer> = Object.create(null);
  for (const [id, q] of Object.entries(questions)) {
    const answer = data.answers[id];
    if (!Object.hasOwn(data.answers, id) || !record(answer)) return invalid();
    if (
      answer.abstain ||
      answer.low_confidence ||
      answer.route === 'review' ||
      answer.unbound ||
      (q.type === 'boolean' && answer.noul === 0.5)
    )
      return { status: 'unavailable', reason: 'low_confidence' };
    answers[id] = readAnswer(q, answer);
  }
  return {
    status: 'answered',
    model,
    answers,
    ...(record(usage) && count(usage.input_tokens) && count(usage.output_tokens)
      ? { usage: { inputTokens: usage.input_tokens, outputTokens: usage.output_tokens } }
      : {}),
  };
}
