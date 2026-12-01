import {
  type AnswerDeps,
  type AnswerInput,
  answerQuestion,
} from "../../retrieval/answer-question.ts";
import type { AnswerResponse } from "../../shared/schemas/answer.ts";

// What the HTTP route (and later an MCP tool) may call to answer a Question.
export type AnswerServices = {
  answer(input: AnswerInput): Promise<AnswerResponse>;
};

export function createAnswerServices(deps: AnswerDeps): AnswerServices {
  return { answer: (input) => answerQuestion(input, deps) };
}
