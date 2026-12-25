import type { ComponentType, ReactElement } from 'react';
import type * as z from 'zod';
import type { BuiltinComponent } from '../core/tool.js';
import {
  blockSchemas,
  chartSchema,
  citationsSchema,
  codeDiffSchema,
  imageGallerySchema,
  type BlockComponent,
  approvalResultSchema,
  approvalSchema,
  dataTableSchema,
  linkListSchema,
  optionListResultSchema,
  optionListSchema,
  planSchema,
  multiChoiceQuestionSchema,
  multiChoiceResultSchema,
  questionFlowResultSchema,
  questionFlowSchema,
  singleChoiceQuestionSchema,
  singleChoiceResultSchema,
  statsSchema,
  textInputQuestionSchema,
  textInputResultSchema,
  textPromptResultSchema,
  textPromptSchema,
} from '../builtins/schemas.js';
import type { BuiltinRenderer, ToolCall } from '../react/registry.js';
import { ApprovalCard, OptionList, QuestionFlow, TextPrompt } from './decisions.js';
import { DataTable, LinkList, Plan, Stats } from './information.js';
import { MultiChoiceQuestion, SingleChoiceQuestion, TextQuestion } from './questions.js';
import { Invalid, Pending, propsFor } from './shared.js';
import { WalkthroughResult } from './walkthrough.js';
import { Chart, Citations, CodeDiff, ImageGallery } from './visual.js';

export {
  ActivityGroup,
  ActivityLine,
  StatusLine,
  StepsGroup,
  ThinkingIndicator,
  TypingDots,
  uniqueSteps,
  type StepEntry,
} from './activity.js';
export {
  Card,
  CardBody,
  CardHeader,
  CardImage,
  CardPoints,
  CardProgress,
  CardSection,
  CardTitle,
  Chip,
  Chips,
  IconTile,
  LevelChip,
  ResourceCard,
  StageReferenceCard,
  TopicChips,
  type ChipTone,
} from './card.js';
export { SpotlightFrame, SpotlightGlow, useSpotlight, type SpotlightColor } from './spotlight.js';
export {
  AnsweredNote,
  MultiChoiceQuestion,
  OptionButton,
  QuestionCard,
  SingleChoiceQuestion,
  TextQuestion,
  optionLetter,
  type ChoiceOption,
  type QuestionLabels,
} from './questions.js';
export {
  ResultTable,
  formatCell,
  isNumericColumn,
  readTable,
  sortRows,
  tableToTsv,
  type ResultTableLabels,
  type TableCell,
  type TableColumn,
  type TableColumnType,
  type TableData,
  type TableSort,
  type TableTone,
} from './table.js';
export {
  KitButton,
  KitIcon,
  KitLink,
  UiKitProvider,
  useUiKit,
  type IconComponent,
  type IconName,
  type KitButtonProps,
  type UiKit,
} from './kit.js';
export {
  ChatEmptyState,
  ChatHeader,
  ChatOutputs,
  HeaderButton,
  chatHeaderActions,
  type ChatHeaderAction,
  type ChatStarter,
} from './chrome.js';
export { AssistantPanel, type AssistantPanelProps } from './panel.js';
export { AssistantHistory, type AssistantHistoryProps } from './history.js';
export { AssistantLauncher, AssistantSheet, type AssistantLauncherProps, type AssistantSheetProps } from './sheet.js';
export {
  ChatStageContext,
  CodeWalkthrough,
  isWalkthroughItem,
  WalkthroughResult,
  type ChatStageHandle,
  type WalkthroughStageItem,
} from './walkthrough.js';
export { AssistantAvatar, AssistantThread, isAwaitingReply, type AssistantThreadProps } from './thread.js';
export { Markdown, type CodeHighlighter, type MarkdownComponents, type MarkdownProps } from './markdown.js';
export { AssistantInspector } from './inspector.js';
export { ToolGallery, ToolPreview, type ToolPreviewProps } from './preview.js';
export {
  MentionChip,
  MessageComposer,
  PastedSnippetCard,
  SuggestionChips,
  type ComposerCommandItem,
  type MentionLook,
  type MessageComposerProps,
  type SuggestionChip,
} from './composer.js';
export {
  Attachment,
  AttachmentInfo,
  AttachmentPreview,
  AttachmentRemove,
  Attachments,
  type AttachmentVariant,
} from './attachments.js';
export { ApprovalCard, OptionList, QuestionFlow, TextPrompt } from './decisions.js';
export { DataTable, LinkList, Plan, Stats } from './information.js';
export { Chart, Citations, CodeDiff, ImageGallery, diffLines } from './visual.js';
export { formatValue } from './format.js';
export {
  Quiz,
  QuizRunner,
  PASS_THRESHOLD,
  isAnswered,
  toQuizAnswerDto,
  type QuizAnswer,
  type QuizEvaluationResult,
  type QuizGrader,
  type QuizOutput,
  type QuizQuestion,
  type QuizRunnerProps,
  type QuizSlots,
  type QuizTheme,
} from './quiz.js';

/** A built-in that shows a server tool's output. */
function information<T>(kind: BuiltinComponent, schema: z.ZodType<T>, View: ComponentType<T & object>): BuiltinRenderer {
  return function InformationBuiltin({ call, props }) {
    if (call.status === 'failed')
      return (
        <div className={`nl-surface nl-invalid nl-${kind}`} role="note">
          {call.errorText ?? 'This step failed.'}
        </div>
      );
    const parsed = propsFor(schema, call, props);
    if (parsed.state === 'pending') return <Pending kind={kind} />;
    if (parsed.state === 'invalid') return <Invalid kind={kind} />;
    return <View {...(parsed.props as T & object)} />;
  };
}

/** A built-in the user answers: the controls while it waits, then the
 * answer as a receipt. */
function decision<T, R>(
  kind: BuiltinComponent,
  schema: z.ZodType<T>,
  resultSchema: z.ZodType<R>,
  render: (props: T, answer: ((result: R) => void) | undefined, result: R | undefined) => ReactElement,
): BuiltinRenderer {
  return function DecisionBuiltin({ call, props }: { call: ToolCall; props: unknown }) {
    const parsed = propsFor(schema, call, props);
    if (parsed.state === 'pending') return <Pending kind={kind} />;
    if (parsed.state === 'invalid') return <Invalid kind={kind} />;
    const result = resultSchema.safeParse(call.output);
    return render(
      parsed.props,
      call.answer as ((result: R) => void) | undefined,
      result.success ? result.data : undefined,
    );
  };
}

/**
 * The built-in tool UIs, by name. Pass them to the registry:
 * `createToolRegistry(manifest, renderers, { builtins: builtinRenderers })`.
 * Tools defined with `askTools.*` or `ui: builtinUi(...)` then render with
 * no client code. Import `nitrolus/ui/styles.css` once for the default look.
 */
export const builtinRenderers: Record<Exclude<BuiltinComponent, 'render' | 'artifact'>, BuiltinRenderer> = {
  'option-list': decision('option-list', optionListSchema, optionListResultSchema, (props, answer, result) => (
    <OptionList {...props} selected={result?.selected} onConfirm={answer && ((selected) => answer({ selected }))} />
  )),
  'text-prompt': decision('text-prompt', textPromptSchema, textPromptResultSchema, (props, answer, result) => (
    <TextPrompt {...props} text={result?.text} onSubmit={answer && ((text) => answer({ text }))} />
  )),
  approval: decision('approval', approvalSchema, approvalResultSchema, (props, answer, result) => (
    <ApprovalCard {...props} decision={result?.decision} onDecide={answer && ((decision) => answer({ decision }))} />
  )),
  'question-flow': decision('question-flow', questionFlowSchema, questionFlowResultSchema, (props, answer, result) => (
    <QuestionFlow {...props} answers={result?.answers} onComplete={answer && ((answers) => answer({ answers }))} />
  )),
  // AB's question cards. Skipping answers null; once answered, read-only.
  'single-choice': decision('single-choice', singleChoiceQuestionSchema, singleChoiceResultSchema, (props, answer, result) => (
    <SingleChoiceQuestion
      {...props}
      selectedValue={result ? result.value : answer ? undefined : null}
      onAnswer={(value) => answer?.({ value })}
      onSkip={() => answer?.({ value: null })}
    />
  )),
  'multi-choice': decision('multi-choice', multiChoiceQuestionSchema, multiChoiceResultSchema, (props, answer, result) => (
    <MultiChoiceQuestion
      {...props}
      selectedValues={result ? result.values : answer ? undefined : null}
      onAnswer={(values) => answer?.({ values })}
      onSkip={() => answer?.({ values: null })}
    />
  )),
  'text-input': decision('text-input', textInputQuestionSchema, textInputResultSchema, (props, answer, result) => (
    <TextQuestion
      {...props}
      answerValue={result ? result.text : answer ? undefined : null}
      onAnswer={(text) => answer?.({ text })}
      onSkip={() => answer?.({ text: null })}
    />
  )),
  walkthrough: WalkthroughResult,
  plan: information('plan', planSchema, Plan),
  'link-list': information('link-list', linkListSchema, LinkList),
  'data-table': information('data-table', dataTableSchema, DataTable),
  stats: information('stats', statsSchema, Stats),
  chart: information('chart', chartSchema, Chart),
  citations: information('citations', citationsSchema, Citations),
  'code-diff': information('code-diff', codeDiffSchema, CodeDiff),
  'image-gallery': information('image-gallery', imageGallerySchema, ImageGallery),
  blocks: Blocks,
};

const BLOCK_VIEWS: Record<BlockComponent, ComponentType<any>> = {
  plan: Plan,
  'link-list': LinkList,
  'data-table': DataTable,
  stats: Stats,
  chart: Chart,
  citations: Citations,
  'code-diff': CodeDiff,
  'image-gallery': ImageGallery,
};

/** The blocks a `showTool` call composed, each checked on its own, so one
 * bad block doesn't hide the rest. */
function Blocks({ call, props }: { call: ToolCall; props: unknown }) {
  if (call.status === 'streaming-input') return <Pending kind="blocks" />;
  const blocks = (props as { blocks?: unknown })?.blocks;
  if (!Array.isArray(blocks)) return <Invalid kind="blocks" />;
  return (
    <div className="nl-blocks">
      {blocks.map((block: { component?: string; props?: unknown }, index) => {
        const component = block?.component as BlockComponent;
        const schema = blockSchemas[component];
        const parsed = schema?.safeParse(block.props);
        if (!parsed?.success) return <Invalid key={index} kind={component ?? 'block'} />;
        const View = BLOCK_VIEWS[component];
        return <View key={index} {...(parsed.data as object)} />;
      })}
    </div>
  );
}

/**
 * The approval prompt for a call that waits for the user (a tainted call,
 * or a tool that always asks): pass it to the registry as `Approval`.
 */
export function ToolApproval({ call }: { call: ToolCall }) {
  const details = call.input && typeof call.input === 'object'
    ? Object.entries(call.input as Record<string, unknown>).slice(0, 6).map(([key, value]) => ({
        key,
        value: typeof value === 'string' ? value : JSON.stringify(value),
      }))
    : [];
  return (
    <ApprovalCard
      title={`Allow ${call.label ?? call.name}?`}
      description="The assistant wants to run this. Check the details first."
      metadata={details}
      confirmLabel="Allow"
      cancelLabel="Deny"
      onDecide={call.approve && ((decision) => call.approve!(decision === 'approved'))}
    />
  );
}
