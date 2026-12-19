/**
 * A small, deterministic English wording guide. No model, network, recording,
 * speaker classification, emotion scoring, or persistent state is used here.
 */
export const MAX_INPUT_LENGTH = 2000;
export const PROFILES = Object.freeze(['literal', 'concise', 'detailed']);
export const VERSION = '1.0.0';

export const CUE_OPTIONS = Object.freeze([
  Object.freeze({
    id: 'short-reply', label: 'A short reply',
    note: 'A brief reply can reflect many things; it does not establish emotion or interest.',
  }),
  Object.freeze({
    id: 'long-pause', label: 'A pause before replying',
    note: 'A pause can have many causes; it does not establish reluctance or disagreement.',
  }),
  Object.freeze({
    id: 'different-volume', label: 'A change in voice volume',
    note: 'Volume varies with surroundings and communication style; it does not identify emotion.',
  }),
  Object.freeze({
    id: 'smiling', label: 'A smile',
    note: 'A smile can have different meanings for different people; it cannot establish agreement or comfort.',
  }),
  Object.freeze({
    id: 'text-only', label: 'Only a written message',
    note: 'Tone is unavailable from text alone; punctuation does not establish the intended tone.',
  }),
]);

const LIMITS = Object.freeze([
  'Words alone do not establish tone, emotion, sarcasm, or intent.',
  'Contextual cues are reported by you and are not independently verified.',
  'This local guide uses a small set of English wording patterns. It is not an emotion detector or a general translator.',
]);

const UNRECOGNIZED = {
  id: 'unrecognized',
  basis: 'No supported wording pattern matched.',
  literal: {
    concise: 'This guide cannot safely paraphrase this wording.',
    literal: 'This guide cannot safely paraphrase this wording. Keep the original and ask what the speaker means.',
    detailed: 'This guide cannot safely paraphrase this wording. It has no supported pattern for this sentence and cannot resolve its references, language, or shared context.',
  },
  possibilities: [
    {
      label: 'A direct reading',
      short: 'The words may be intended directly.',
      explanation: 'The speaker may intend the words directly, without an additional implied meaning.',
      detail: 'A specific paraphrase would require more understanding than this small guide provides.',
    },
    {
      label: 'Shared context',
      short: 'A shared reference or expression could change the meaning.',
      explanation: 'A shared reference, idiom, or language convention could affect how the words are understood.',
      detail: 'The guide has no access to the surrounding conversation or the speaker\u2019s intended meaning.',
    },
  ],
  clarification: 'What do you mean by that, and is there anything you would like me to do?',
};

const PATTERNS = [
  {
    id: 'fine',
    matches: /^(?:fine(?: by me)?|(?:i(?:\u2019|')?m|i am|it(?:\u2019|')?s|it is|that(?:\u2019|')?s|that is) fine)[.!?]*$/iu,
    basis: 'A short statement using \u201cfine\u201d.',
    literal: {
      concise: '\u201cFine\u201d can mean acceptable or satisfactory.',
      literal: '\u201cFine\u201d commonly describes something as acceptable or satisfactory.',
      detailed: '\u201cFine\u201d commonly describes something as acceptable or satisfactory. The word alone does not tell you how enthusiastic the speaker feels or whether they want to say more.',
    },
    possibilities: [
      { label: 'Acceptance', short: 'It could mean the option works for them.', explanation: 'They could be saying that the option or situation is acceptable.', detail: 'If a decision is needed, you can ask whether they want to go ahead.' },
      { label: 'A brief acknowledgment', short: 'It could be a short acknowledgment.', explanation: 'It could be a quick acknowledgment with little additional meaning.', detail: 'People vary in how much detail they prefer to include in a reply.' },
      { label: 'Something left unsaid', short: 'There could be more they have not explained.', explanation: 'There could be something they have not explained, but the word does not establish a concern.', detail: 'An invitation to add detail can help without assuming that something is wrong.' },
    ],
    clarification: 'When you say \u201cfine\u201d, does this work for you, or is there anything you would like to change?',
  },
  {
    id: 'great',
    matches: /^(?:great(?: job)?|oh[,]? great|that(?:\u2019|')?s great|that is great)(?:[.!?]*|, another meeting[.!?]*)$/iu,
    basis: 'A short positive expression using \u201cgreat\u201d.',
    literal: {
      concise: '\u201cGreat\u201d is a positive description.',
      literal: 'The ordinary literal meaning of \u201cgreat\u201d is very good or positive.',
      detailed: 'The ordinary literal meaning of \u201cgreat\u201d is very good or positive. A positive word can also be used as a routine reply or nonliterally, so the literal meaning does not settle the intended tone.',
    },
    possibilities: [
      { label: 'A positive response', short: 'It could express approval.', explanation: 'They could be expressing approval or enthusiasm.', detail: 'The amount of enthusiasm cannot be measured from this word.' },
      { label: 'A routine reply', short: 'It could acknowledge the message.', explanation: 'It could be a short way to acknowledge what was said.', detail: 'A familiar conversational phrase may carry little extra information.' },
      { label: 'Nonliteral use', short: 'In some contexts it could be ironic.', explanation: 'In some contexts the word could be used ironically; the wording alone cannot establish that.', detail: 'Knowing the situation or asking directly is more useful than assigning a tone from punctuation.' },
    ],
    clarification: 'Do you mean that sounds good to you, or did you mean it another way?',
  },
  {
    id: 'maybe',
    matches: /^(?:maybe(?: later| tomorrow)?|perhaps(?: later)?|we(?:\u2019|')?ll see|we will see|i(?:\u2019|')?ll think about it|i will think about it)[.!?]*$/iu,
    basis: 'A short phrase that leaves a decision open.',
    literal: {
      concise: 'This leaves the answer undecided.',
      literal: 'The wording leaves the answer open. It is not a clear commitment.',
      detailed: 'The wording leaves the answer open and does not make a clear commitment. It does not establish whether the speaker expects to agree later, needs time, or prefers to decline indirectly.',
    },
    possibilities: [
      { label: 'Still deciding', short: 'They may be unsure.', explanation: 'They may still be deciding or need more information.', detail: 'A follow-up can ask what information would help.' },
      { label: 'More time', short: 'They may want to decide later.', explanation: 'They may want more time before deciding.', detail: 'If timing matters to you, it is reasonable to agree on when to check again.' },
      { label: 'A possible decline', short: 'It could be an indirect decline.', explanation: 'It could be an indirect way to decline, but the wording does not confirm that.', detail: 'Offer room for a clear no without treating uncertainty as agreement.' },
    ],
    clarification: 'Would you like more time to decide, or should I make another plan?',
  },
  {
    id: 'indirect-request',
    matches: /^(?:can|could|would) you (?:please )?(?:send|open|close|help|pass|share|check|move|turn|bring|give|tell|show|wait)\b[^\n.!?]*[?!.]*$/iu,
    basis: 'A question beginning with \u201ccan\u201d, \u201ccould\u201d, or \u201cwould you\u201d and a supported action word.',
    literal: {
      concise: 'This is a question about ability or willingness.',
      literal: 'The sentence is phrased as a question about someone\u2019s ability or willingness to do something.',
      detailed: 'The sentence is phrased as a question about someone\u2019s ability or willingness to do something. In everyday English, this form can also be used to make a polite request.',
    },
    possibilities: [
      { label: 'A request to act', short: 'It could be a polite request.', explanation: 'It could be a polite request for you to do the action.', detail: 'The wording alone may not tell you whether the action is needed immediately.' },
      { label: 'A question about ability', short: 'They could be checking whether you can do it.', explanation: 'They could be asking whether you can or are willing to do it.', detail: 'A conversation about plans or capabilities can use the same question form.' },
    ],
    clarification: 'Are you asking me to do that now, or checking whether I can?',
  },
  {
    id: 'talk',
    matches: /^(?:we need to talk|can we talk|could we talk)[.!?]*$/iu,
    basis: 'A short expression about having a conversation.',
    literal: {
      concise: 'This brings up having a conversation.',
      literal: 'The wording brings up having a conversation without specifying the topic.',
      detailed: 'The wording brings up having a conversation without specifying the topic. It does not, by itself, establish urgency, seriousness, or what the speaker is feeling.',
    },
    possibilities: [
      { label: 'A practical topic', short: 'There may be something to arrange or explain.', explanation: 'They may want to discuss a practical matter or share information.', detail: 'Asking for the topic can reduce uncertainty before the conversation begins.' },
      { label: 'A topic needing attention', short: 'They may want time for an important topic.', explanation: 'They may want time or privacy for a topic that matters to them.', detail: 'That possibility does not tell you whether the topic is positive, negative, or neutral.' },
    ],
    clarification: 'What would you like to talk about, and when would be a good time?',
  },
  {
    id: 'no-worries',
    matches: /^(?:no worries|no problem)[.!?]*$/iu,
    basis: 'A common English reassurance or acknowledgment.',
    literal: {
      concise: 'This commonly means there is no need to worry.',
      literal: 'This is commonly used to say that something is not a problem or that there is no need to worry.',
      detailed: 'This is commonly used to say that something is not a problem or that there is no need to worry. A familiar phrase does not show every feeling the person may have about the situation.',
    },
    possibilities: [
      { label: 'Reassurance', short: 'They could be offering reassurance.', explanation: 'They could be reassuring you that the situation is okay with them.', detail: 'You can ask a concrete follow-up if you still need to know whether something should change.' },
      { label: 'A customary reply', short: 'It could be a familiar polite reply.', explanation: 'It could be a customary response to thanks or an apology.', detail: 'The same phrase can be used in several situations without a deeper implication.' },
    ],
    clarification: 'Is there anything you would like me to do differently next time?',
  },
  {
    id: 'break-a-leg',
    matches: /^break a leg[.!?]*$/iu,
    basis: 'A familiar English idiom.',
    literal: {
      concise: 'This familiar idiom often means \u201cgood luck\u201d.',
      literal: '\u201cBreak a leg\u201d is a familiar English idiom often used to wish someone good luck, especially before a performance.',
      detailed: 'Taken word for word, this phrase names an injury. As a familiar English idiom it often means \u201cgood luck\u201d, especially before a performance. Context matters when deciding whether the idiom is being used.',
    },
    possibilities: [
      { label: 'A good-luck wish', short: 'They could be wishing you good luck.', explanation: 'They could be using the familiar idiom to wish you good luck.', detail: 'This reading fits many performance-related conversations.' },
      { label: 'A different context', short: 'The surrounding discussion could give it another meaning.', explanation: 'A different surrounding discussion could give the same words another meaning.', detail: 'The guide cannot settle an unfamiliar context from this phrase alone.' },
    ],
    clarification: 'Are you using that expression to mean \u201cgood luck\u201d?',
  },
];

function normalizeCues(cues) {
  if (!Array.isArray(cues)) return { cues: [], unsupportedCueCount: 1 };
  const selected = new Set();
  let unsupportedCueCount = 0;
  for (const id of cues) {
    if (typeof id === 'string' && CUE_OPTIONS.some(cue => cue.id === id)) selected.add(id);
    else unsupportedCueCount += 1;
  }
  return {
    cues: CUE_OPTIONS.filter(cue => selected.has(cue.id)).map(cue => ({ ...cue, source: 'user-reported' })),
    unsupportedCueCount,
  };
}

export function interpretText({ text, profile = 'literal', cues = [] } = {}) {
  const original = typeof text === 'string' ? text : '';
  const characterCount = [...original].length;
  const chosenProfile = PROFILES.includes(profile) ? profile : 'literal';
  const context = normalizeCues(cues);
  const result = {
    status: 'ready', original, characterCount, profile: chosenProfile,
    processing: 'local', method: 'wording-context-guide', version: VERSION,
    pattern: 'unrecognized', basis: '', literal: '', possibilities: [], clarification: '',
    uncertainty: 'The intended tone and meaning remain unknown. This guide cannot establish what the speaker feels or intends.',
    limits: [...LIMITS], ...context,
  };
  if (context.unsupportedCueCount) {
    result.limits.push('Unsupported cue values were ignored; they cannot establish context or intent.');
  }
  if (typeof text !== 'string') return { ...result, status: 'invalid' };
  if (characterCount > MAX_INPUT_LENGTH) return { ...result, status: 'too-long' };
  if (!original.trim()) return { ...result, status: 'empty' };

  const comparisonText = original.trim().replace(/[ \t]+/gu, ' ');
  const pattern = PATTERNS.find(rule => rule.matches.test(comparisonText)) ?? UNRECOGNIZED;
  result.pattern = pattern.id;
  result.basis = pattern.basis;
  result.literal = pattern.literal[chosenProfile];
  result.possibilities = pattern.possibilities.map(possibility => ({
    label: possibility.label,
    explanation: chosenProfile === 'concise' ? possibility.short
      : chosenProfile === 'detailed' ? `${possibility.explanation} ${possibility.detail}`
        : possibility.explanation,
  }));
  result.clarification = pattern.clarification;
  return result;
}

/** Intentionally no option to include wording, generated content, or cue values. */
export function exportMetadata(result) {
  return {
    application: 'jaxons-aura',
    version: VERSION,
    recordType: 'unsigned-local-metadata',
    processing: 'local',
    method: 'wording-context-guide',
    profile: PROFILES.includes(result?.profile) ? result.profile : 'literal',
    status: ['ready', 'empty', 'too-long', 'invalid', 'direct'].includes(result?.status) ? result.status : 'invalid',
    characterCount: Number.isSafeInteger(result?.characterCount) && result.characterCount >= 0 ? result.characterCount : 0,
  };
}
