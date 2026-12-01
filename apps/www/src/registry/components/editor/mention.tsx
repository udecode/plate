'use client';

import { cn } from 'cn';
import { IS_APPLE } from 'platejs';
import { MentionPlugin } from 'platejs/mention/react';
import {
  type EditableSiblingProps,
  type EditorElementProps,
  EditorElement,
  useEditorFocused,
  useEditorReadOnly,
  useElementSelected,
} from 'platejs/react';
import * as React from 'react';

import { useMounted } from '@/registry/hooks/use-mounted';
import { inlineSuggestionVariants } from '@/registry/lib/inline-suggestion';

import {
  InlineCombobox,
  InlineComboboxContent,
  InlineComboboxEmpty,
  InlineComboboxGroup,
  InlineComboboxItem,
  rankOptions,
  useInlineComboboxQuery,
} from './inline-combobox';

export function MentionElement(
  props: EditorElementProps<typeof MentionPlugin> & {
    prefix?: string;
  }
) {
  const { element } = props;
  const selected = useElementSelected({ mode: 'text' });
  const focused = useEditorFocused();
  const readOnly = useEditorReadOnly();
  const mounted = useMounted();
  const label = element.label ?? element.ref;
  const leaf = element.children[0];
  const hasUnderline = leaf.underline === true;
  const hasStrikethrough = leaf.strikethrough === true;

  return (
    <EditorElement
      {...props}
      as="span"
      className={cn(
        'inline-block rounded-md bg-muted px-1.5 py-0.5 align-baseline font-medium text-sm',
        inlineSuggestionVariants(),
        selected && focused && 'ring-2 ring-ring',
        leaf.bold === true && 'font-bold',
        leaf.italic === true && 'italic',
        hasUnderline && hasStrikethrough
          ? '[text-decoration-line:underline_line-through]'
          : cn(hasUnderline && 'underline', hasStrikethrough && 'line-through')
      )}
      attributes={{
        ...props.attributes,
        contentEditable: false,
        'data-editor-value': label,
        draggable: !readOnly,
      }}
    >
      {mounted && IS_APPLE ? (
        // Mac OS IME https://github.com/ianstormtaylor/slate/issues/3490
        <>
          {props.children}
          {props.prefix}
          {label}
        </>
      ) : (
        // Others like Android https://github.com/ianstormtaylor/slate/pull/5360
        <>
          {props.prefix}
          {label}
          {props.children}
        </>
      )}
    </EditorElement>
  );
}

const MENTION_PREVIOUS_CHAR_PATTERN = /^$|^[\s"']$/;

export function MentionCombobox({ editableRef }: EditableSiblingProps) {
  return (
    <InlineCombobox
      editableRef={editableRef}
      trigger="@"
      triggerPreviousCharPattern={MENTION_PREVIOUS_CHAR_PATTERN}
    >
      <MentionComboboxContent />
    </InlineCombobox>
  );
}

function MentionComboboxContent() {
  const query = useInlineComboboxQuery();

  return (
    <InlineComboboxContent className="my-1.5">
      <InlineComboboxEmpty>No results</InlineComboboxEmpty>

      <InlineComboboxGroup>
        {rankOptions(MENTIONABLES, query).map((item) => (
          <InlineComboboxItem
            key={item.ref}
            onSelect={(tx) => {
              tx.plugin(MentionPlugin).insert(
                {
                  label: item.label,
                  ref: item.ref,
                },
                { trailingSpace: true }
              );
            }}
          >
            {item.label}
          </InlineComboboxItem>
        ))}
      </InlineComboboxGroup>
    </InlineComboboxContent>
  );
}

const MENTIONABLES = [
  { ref: '0', label: 'Aayla Secura' },
  { ref: '1', label: 'Adi Gallia' },
  {
    ref: '2',
    label: 'Admiral Dodd Rancit',
  },
  {
    ref: '3',
    label: 'Admiral Firmus Piett',
  },
  {
    ref: '4',
    label: 'Admiral Gial Ackbar',
  },
  { ref: '5', label: 'Admiral Ozzel' },
  { ref: '6', label: 'Admiral Raddus' },
  {
    ref: '7',
    label: 'Admiral Terrinald Screed',
  },
  { ref: '8', label: 'Admiral Trench' },
  {
    ref: '9',
    label: 'Admiral U.O. Statura',
  },
  { ref: '10', label: 'Agen Kolar' },
  { ref: '11', label: 'Agent Kallus' },
  {
    ref: '12',
    label: 'Aiolin and Morit Astarte',
  },
  { ref: '13', label: 'Aks Moe' },
  { ref: '14', label: 'Almec' },
  { ref: '15', label: 'Alton Kastle' },
  { ref: '16', label: 'Amee' },
  { ref: '17', label: 'AP-5' },
  { ref: '18', label: 'Armitage Hux' },
  { ref: '19', label: 'Artoo' },
  { ref: '20', label: 'Arvel Crynyd' },
  { ref: '21', label: 'Asajj Ventress' },
  { ref: '22', label: 'Aurra Sing' },
  { ref: '23', label: 'AZI-3' },
  { ref: '24', label: 'Bala-Tik' },
  { ref: '25', label: 'Barada' },
  { ref: '26', label: 'Bargwill Tomder' },
  { ref: '27', label: 'Baron Papanoida' },
  { ref: '28', label: 'Barriss Offee' },
  { ref: '29', label: 'Baze Malbus' },
  { ref: '30', label: 'Bazine Netal' },
  { ref: '31', label: 'BB-8' },
  { ref: '32', label: 'BB-9E' },
  { ref: '33', label: 'Ben Quadinaros' },
  { ref: '34', label: 'Berch Teller' },
  { ref: '35', label: 'Beru Lars' },
  { ref: '36', label: 'Bib Fortuna' },
  {
    ref: '37',
    label: 'Biggs Darklighter',
  },
  { ref: '38', label: 'Black Krrsantan' },
  { ref: '39', label: 'Bo-Katan Kryze' },
  { ref: '40', label: 'Boba Fett' },
  { ref: '41', label: 'Bobbajo' },
  { ref: '42', label: 'Bodhi Rook' },
  { ref: '43', label: 'Borvo the Hutt' },
  { ref: '44', label: 'Boss Nass' },
  { ref: '45', label: 'Bossk' },
  {
    ref: '46',
    label: 'Breha Antilles-Organa',
  },
  { ref: '47', label: 'Bren Derlin' },
  { ref: '48', label: 'Brendol Hux' },
  { ref: '49', label: 'BT-1' },
];

export const MentionKit = [
  MentionPlugin.configure({
    component: MentionElement,
    slots: { afterEditable: MentionCombobox },
  }),
];
