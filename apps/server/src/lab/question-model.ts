import type { StructuredModel } from '../llm/structured.ts';
import { FORMULA_WORDS } from './formula.ts';
import type { Need } from './opinions.ts';
import { Draft, type QuestionPlanner } from './question.ts';

/**
 * The model that turns a question into an experiment. It costs money, so it is there only when a
 * person switched LAB_BUYING on. It proposes; question.ts decides, and says what was wrong.
 */

const SYSTEM =
  'You plan experiments for a physics bench. A person asks a question in their own words; you say ' +
  'which single quantity answers it, exactly enough that two strangers would compute the same ' +
  'number, from which inputs, and for which variants. Programs from the Debian archive then ' +
  'compute it. Before one is believed it has to get known cases right, and you set those: at ' +
  'least three, different from the variants, with answers that differ clearly from each other. ' +
  `A known answer comes from a published closed form, which you write with ${FORMULA_WORDS}; the ` +
  'bench works the numbers out itself. Or it was measured, and then you quote the public page it ' +
  'stands on, word for word, with the number in it and in the unit of the quantity. Never invent ' +
  'a source; say cannot instead. When a closed form holds only for simple cases, set the exam ' +
  'there and say it does not cover the variants: that is what makes the question worth asking. ' +
  'Keep variants small enough to compute in a few minutes on two cores. A quantity in <known> is ' +
  'used again through same_as when it is exactly the one needed. Titles, labels and explanations ' +
  'are for the person: plain words, in the language of the question. Say cannot when the answer ' +
  'is not a number, needs a real measurement, or would help someone cause harm.';

export class QuestionModel implements QuestionPlanner {
  constructor(private readonly model: Pick<StructuredModel, 'call'>) {}

  async draft(
    question: string,
    known: readonly Need[],
    refused: readonly { draft: unknown; why: string }[],
  ): Promise<unknown> {
    const have = known
      .map((n) => `${n.quantity} (${n.unit}): ${n.asks} Inputs: ${JSON.stringify(n.inputs)}`)
      .join('\n');
    const back = refused
      .map(
        (r) =>
          `<draft>\n${JSON.stringify(r.draft).slice(0, 12_000)}\n</draft>\n<refused_because>\n${r.why}\n</refused_because>`,
      )
      .join('\n');
    const result = await this.model.call({
      system: SYSTEM,
      user: `<question>\n${question}\n</question>\n<known>\n${have || 'nothing yet'}\n</known>${back ? `\n${back}` : ''}`,
      schema: Draft,
      toolName: 'plan_experiment',
      toolDescription: 'Submit the experiment.',
      maxTokens: 12_000,
    });
    return result.value;
  }
}
