/**
 * One question and its answer. Open, it shows every choice with what it means, in full, and a
 * box for the user's own words; answered and left, it folds to one line.
 */
import { Icon } from "@getpaseo/plugin/client/ui";
import type { ReactNode } from "react";
import { Pressable, Text, View } from "react-native";

import { answerText, draftOf } from "./compose.ts";
import type { Work } from "./desk.ts";
import type { Choice } from "./items.ts";
import { Card, GrowingInput, Mark, TextButton, type Look } from "./look.tsx";
import type { Question } from "./model.ts";

/** The most characters of labels that share a line, all choices together. */
const SHARED_LINE = { wide: 60, compact: 20 } as const;

/** Whether the choices fit beside each other: short labels, and nothing to explain. */
export const sideBySide = (options: readonly Choice[], compact: boolean): boolean =>
  options.length > 1 &&
  options.every(({ description }) => description === undefined) &&
  options.reduce((sum, { label }) => sum + label.length, 0) <=
    (compact ? SHARED_LINE.compact : SHARED_LINE.wide);

export function QuestionCard(props: {
  look: Look;
  question: Question;
  work: Work;
  /** The agent is stopped until this is answered. */
  danger?: boolean;
  /** Beside the header, such as how long ago it was asked. */
  meta?: string;
  /** Below the question: a link, or where to read the rest. */
  children?: ReactNode;
  onPick: (index: number) => void;
  onType: (text: string) => void;
  onChange: () => void;
}) {
  const { look, question, work } = props;
  const { colors } = look;
  const draft = draftOf(work, question);
  const answer = answerText(question, draft);
  const sent = work.sent.has(question.key);
  // What Paseo's providers call a question that came without a header.
  const header = question.header === "Response" ? "Question" : question.header;
  const id = `attention-question-${question.key}`;
  if (sent || (answer && work.active !== question.key))
    return (
      <Card look={look} testID={id}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
          <Icon name="Check" size={14} color={colors.statusSuccess} />
          <Text numberOfLines={1} style={{ flex: 1, color: colors.foreground, fontSize: 14 }}>
            <Text style={{ color: colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>
              {`${header}   `}
            </Text>
            {sent ? "Sent" : answer}
          </Text>
          <TextButton
            look={look}
            label="Change"
            disabled={work.sending}
            testID={`${id}-change`}
            onPress={props.onChange}
          />
        </View>
      </Card>
    );
  const row = sideBySide(question.options, look.compact);
  return (
    <Card look={look} danger={props.danger} testID={id}>
      <View style={{ gap: 2 }}>
        <View style={{ flexDirection: "row", gap: 10 }}>
          <Text
            style={{
              flex: 1,
              color: props.danger ? colors.statusDanger : colors.foregroundMuted,
              fontSize: 12,
              fontWeight: "600",
            }}
          >
            {header}
          </Text>
          {props.meta ? (
            <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{props.meta}</Text>
          ) : null}
        </View>
        {question.text !== question.header ? (
          <Text
            selectable
            style={{ color: colors.foreground, fontSize: 14, fontWeight: "500", lineHeight: 20 }}
          >
            {question.text}
          </Text>
        ) : null}
      </View>
      {props.children}
      {question.options.length ? (
        <View
          accessibilityRole={question.multiSelect ? undefined : "radiogroup"}
          style={{ flexDirection: row ? "row" : "column", gap: 6 }}
        >
          {question.options.map((option, index) => (
            <Option
              key={index}
              look={look}
              option={option}
              on={draft.picked.includes(index)}
              box={question.multiSelect}
              share={row}
              disabled={work.sending}
              testID={`${id}-option-${index}`}
              onPress={() => props.onPick(index)}
            />
          ))}
        </View>
      ) : null}
      {question.ownWords ? (
        <GrowingInput
          look={look}
          value={draft.text}
          disabled={work.sending}
          label={`Answer to ${question.header}`}
          placeholder={
            question.placeholder ??
            (question.options.length ? "Or in your own words…" : "Your answer…")
          }
          testID={`${id}-text`}
          onChange={props.onType}
        />
      ) : null}
    </Card>
  );
}

function Option(props: {
  look: Look;
  option: Choice;
  on: boolean;
  box: boolean;
  /** Beside the others, in equal parts of one line. */
  share: boolean;
  disabled: boolean;
  testID: string;
  onPress: () => void;
}) {
  const { look, option, on } = props;
  const { colors } = look;
  return (
    <Pressable
      accessibilityRole={props.box ? "checkbox" : "radio"}
      accessibilityState={{ checked: on, disabled: props.disabled }}
      disabled={props.disabled}
      testID={props.testID}
      onPress={props.onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        gap: 10,
        paddingHorizontal: 12,
        paddingVertical: 9,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: on ? colors.accent : colors.border,
        backgroundColor: on || pressed ? colors.surface2 : colors.surface0,
        ...(props.share ? { flex: 1, minWidth: 0 } : {}),
      })}
    >
      <Mark look={look} on={on} box={props.box} />
      <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
        <Text style={{ color: colors.foreground, fontSize: 14, fontWeight: "500", lineHeight: 20 }}>
          {option.label}
        </Text>
        {option.description ? (
          <Text style={{ color: colors.foregroundMuted, fontSize: 13, lineHeight: 18 }}>
            {option.description}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}
