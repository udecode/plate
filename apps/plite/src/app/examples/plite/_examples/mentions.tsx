import { cva } from 'class-variance-authority';
import {
  defineEditorSchema,
  property,
  type Range,
  RangeApi,
  schema,
  type SchemaElementFor,
  TextApi,
} from 'platejs';
import { history } from 'platejs/history';
import {
  EditorContent,
  type RenderElementProps,
  type RenderLeafProps,
  type RenderVoidProps,
  EditorRoot,
  useEditorFocused,
  useElementSelected,
  useCreateEditor,
} from 'platejs/react';
import {
  type KeyboardEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';

import { cn } from '@/utils/cn';

import { Portal } from './components';

const MentionSchema = defineEditorSchema('mentionsSchema', {
  elements: {
    mention: {
      properties: { character: property.string() },
      void: 'markable-inline',
    },
    paragraph: {
      content: schema.content.any(
        [schema.content.text(), schema.content.type('mention')],
        { default: 'text', min: 1 }
      ),
    },
  },
  properties: [
    schema.textProperty(
      'bold',
      property.boolean({ default: false, omitDefault: true })
    ),
    schema.textProperty(
      'code',
      property.boolean({ default: false, omitDefault: true })
    ),
    schema.textProperty(
      'italic',
      property.boolean({ default: false, omitDefault: true })
    ),
    schema.textProperty(
      'underline',
      property.boolean({ default: false, omitDefault: true })
    ),
  ],
  root: schema.content.type('paragraph', {
    default: { type: 'paragraph' },
    min: 1,
  }),
  unknown: 'reject',
});

type MentionElement = SchemaElementFor<typeof MentionSchema, 'mention'>;
type MentionValueElement = SchemaElementFor<typeof MentionSchema>;
type ParagraphElement = SchemaElementFor<typeof MentionSchema, 'paragraph'>;
const mentionMenuItemVariants = cva('editor-mentions-menu-item', {
  variants: {
    active: {
      false: null,
      true: 'is-active',
    },
  },
});

const MENTION_AFTER_PATTERN = /^(\s|$)/;
const MENTION_BEFORE_PATTERN = /(?:^|\s)@(\w+)$/;

const mentionVariants = cva('editor-mentions-mention', {
  variants: {
    bold: {
      false: null,
      true: 'is-bold',
    },
    italic: {
      false: null,
      true: 'is-italic',
    },
    selected: {
      false: null,
      true: 'is-selected',
    },
  },
});

const MentionExample = () => {
  const ref = useRef<HTMLDivElement | null>(null);
  const [target, setTarget] = useState<Range | null>(null);
  const [index, setIndex] = useState(0);
  const [search, setSearch] = useState('');
  const editor = useCreateEditor({
    plugins: [history(), MentionSchema],
    initialValue: [
      {
        type: 'paragraph',
        children: [
          {
            text: 'This example shows how you might implement a simple ',
          },
          {
            text: '@-mentions',
            bold: true,
          },
          {
            text: ' feature that lets users autocomplete mentioning a user by their username. Which, in this case means Star Wars characters. The ',
          },
          {
            text: 'mentions',
            bold: true,
          },
          {
            text: ' are rendered as ',
          },
          {
            text: 'void inline elements',
            code: true,
          },
          {
            text: ' inside the document.',
          },
        ],
      },
      {
        type: 'paragraph',
        children: [
          { text: 'Try mentioning characters, like ' },
          {
            type: 'mention',
            character: 'R2-D2',
            children: [{ text: '', bold: true }],
          },
          { text: ' or ' },
          {
            type: 'mention',
            character: 'Mace Windu',
            children: [{ text: '' }],
          },
          { text: '!' },
        ],
      },
    ],
  });
  const insertMention = useCallback(
    (character: string, range?: Range | null) => {
      editor.update((tx) => {
        if (range) {
          tx.selection.set(range);
        }
        tx.nodes.insert([
          { type: 'mention', character, children: [{ text: '' }] },
          { text: '' },
        ]);
      });
    },
    [editor]
  );

  const chars = CHARACTERS.filter((c) =>
    c.toLowerCase().startsWith(search.toLowerCase())
  ).slice(0, 10);

  const onKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (target && chars.length > 0) {
        switch (event.key) {
          case 'ArrowDown': {
            const prevIndex = index >= chars.length - 1 ? 0 : index + 1;
            setIndex(prevIndex);
            return true;
          }
          case 'ArrowUp': {
            const nextIndex = index <= 0 ? chars.length - 1 : index - 1;
            setIndex(nextIndex);
            return true;
          }
          case 'Tab':
          case 'Enter': {
            insertMention(chars[index], target);
            setTarget(null);
            return true;
          }
          case 'Escape': {
            setTarget(null);
            return true;
          }
        }
      }

      return undefined;
    },
    [chars, index, insertMention, target]
  );

  useEffect(() => {
    if (target && chars.length > 0 && ref.current) {
      const el = ref.current;
      const rect = editor.api.dom.resolveRangeRect(target);

      if (!rect) {
        return;
      }

      el.style.top = `${rect.top + window.pageYOffset + 24}px`;
      el.style.left = `${rect.left + window.pageXOffset}px`;
    }
  }, [chars.length, editor, index, search, target]);

  return (
    <EditorRoot
      editor={editor}
      onCommit={() => {
        const match = editor.read((state) => {
          const selection = state.selection();

          if (selection && RangeApi.isCollapsed(selection)) {
            const [start] = RangeApi.edges(selection);
            const wordBefore = state.points.before(start, { unit: 'word' });
            const before = wordBefore && state.points.before(wordBefore);
            const beforeRange =
              before && state.ranges.get({ anchor: before, focus: start });
            const beforeText = beforeRange && state.text.string(beforeRange);
            const beforeMatch = beforeText?.match(MENTION_BEFORE_PATTERN);
            const after = state.points.after(start);
            const afterRange = state.ranges.get(start, after);
            const afterText = afterRange && state.text.string(afterRange);
            const afterMatch = afterText?.match(MENTION_AFTER_PATTERN);

            if (beforeMatch && afterMatch && beforeRange) {
              const mentionStart = {
                path: start.path,
                offset: start.offset - beforeMatch[1].length - 1,
              };

              const range = state.ranges.get({
                anchor: mentionStart,
                focus: start,
              });

              if (range) return { range, search: beforeMatch[1] };
            }
          }

          return null;
        });

        if (match) {
          setTarget(match.range);
          setSearch(match.search);
          setIndex(0);
          return;
        }

        setTarget(null);
      }}
    >
      <EditorContent
        onKeyDown={onKeyDown}
        placeholder="Enter some text..."
        renderElement={renderElement}
        renderLeaf={Leaf}
        renderVoid={renderVoid}
      />
      {target && chars.length > 0 && (
        <Portal>
          <div
            className="editor-mentions-menu"
            data-cy="mentions-portal"
            ref={ref}
          >
            {chars.map((char, i) => (
              <button
                className={cn(mentionMenuItemVariants({ active: i === index }))}
                key={char}
                onClick={() => {
                  insertMention(char, target);
                  setTarget(null);
                }}
                onMouseDown={(event) => event.preventDefault()}
                type="button"
              >
                {char}
              </button>
            ))}
          </div>
        </Portal>
      )}
    </EditorRoot>
  );
};

const renderElement = (props: RenderElementProps<MentionValueElement>) => {
  switch (props.element.type) {
    case 'paragraph': {
      return <Paragraph {...(props as RenderElementProps<ParagraphElement>)} />;
    }
    default: {
      return <span {...props.attributes}>{props.children}</span>;
    }
  }
};

const renderVoid = ({
  element,
  slots,
}: RenderVoidProps<MentionValueElement>) => {
  switch (element.type) {
    case 'mention': {
      return <Mention element={element} slots={slots} />;
    }
    default: {
      return null;
    }
  }
};

// Borrow mark renderers from the Rich Text example.
// In a real project you would get these from the same mark/rendering module.
const Leaf = ({
  attributes,
  children: initialChildren,
  leaf,
}: RenderLeafProps) => {
  let children = initialChildren;
  if (leaf.bold) {
    children = <strong>{children}</strong>;
  }
  if (leaf.code) {
    children = <code>{children}</code>;
  }
  if (leaf.italic) {
    children = <em>{children}</em>;
  }
  if (leaf.underline) {
    children = <u>{children}</u>;
  }

  return <span {...attributes}>{children}</span>;
};

const Paragraph = ({
  attributes,
  children,
}: RenderElementProps<ParagraphElement>) => <p {...attributes}>{children}</p>;

const Mention = ({ element }: RenderVoidProps<MentionElement>) => {
  const focused = useEditorFocused();
  const selected = useElementSelected();
  const text = TextApi.isText(element.children[0]) ? element.children[0] : null;
  const character =
    typeof element.character === 'string' ? element.character : '';

  return (
    <span
      className={cn(
        mentionVariants({
          bold: Boolean(text?.bold),
          italic: Boolean(text?.italic),
          selected: selected && focused,
        })
      )}
      data-cy={`mention-${character.replace(' ', '-')}`}
    >
      @{character}
    </span>
  );
};

const CHARACTERS = [
  'Aayla Secura',
  'Adi Gallia',
  'Admiral Dodd Rancit',
  'Admiral Firmus Piett',
  'Admiral Gial Ackbar',
  'Admiral Ozzel',
  'Admiral Raddus',
  'Admiral Terrinald Screed',
  'Admiral Trench',
  'Admiral U.O. Statura',
  'Agen Kolar',
  'Agent Kallus',
  'Aiolin and Morit Astarte',
  'Aks Moe',
  'Almec',
  'Alton Kastle',
  'Amee',
  'AP-5',
  'Armitage Hux',
  'Artoo',
  'Arvel Crynyd',
  'Asajj Ventress',
  'Aurra Sing',
  'AZI-3',
  'Bala-Tik',
  'Barada',
  'Bargwill Tomder',
  'Baron Papanoida',
  'Barriss Offee',
  'Baze Malbus',
  'Bazine Netal',
  'BB-8',
  'BB-9E',
  'Ben Quadinaros',
  'Berch Teller',
  'Beru Lars',
  'Bib Fortuna',
  'Biggs Darklighter',
  'Black Krrsantan',
  'Bo-Katan Kryze',
  'Boba Fett',
  'Bobbajo',
  'Bodhi Rook',
  'Borvo the Hutt',
  'Boss Nass',
  'Bossk',
  'Breha Antilles-Organa',
  'Bren Derlin',
  'Brendol Hux',
  'BT-1',
  'C-3PO',
  'C1-10P',
  'Cad Bane',
  'Caluan Ematt',
  'Captain Gregor',
  'Captain Phasma',
  'Captain Quarsh Panaka',
  'Captain Rex',
  'Carlist Rieekan',
  'Casca Panzoro',
  'Cassian Andor',
  'Cassio Tagge',
  'Cham Syndulla',
  'Che Amanwe Papanoida',
  'Chewbacca',
  'Chi Eekway Papanoida',
  'Chief Chirpa',
  'Chirrut Îmwe',
  'Ciena Ree',
  'Cin Drallig',
  'Clegg Holdfast',
  'Cliegg Lars',
  'Coleman Kcaj',
  'Coleman Trebor',
  'Colonel Kaplan',
  'Commander Bly',
  'Commander Cody (CC-2224)',
  'Commander Fil (CC-3714)',
  'Commander Fox',
  'Commander Gree',
  'Commander Jet',
  'Commander Wolffe',
  'Conan Antonio Motti',
  'Conder Kyl',
  'Constable Zuvio',
  'Cordé',
  'Cpatain Typho',
  'Crix Madine',
  'Cut Lawquane',
  'Dak Ralter',
  'Dapp',
  'Darth Bane',
  'Darth Maul',
  'Darth Tyranus',
  'Daultay Dofine',
  'Del Meeko',
  'Delian Mors',
  'Dengar',
  'Depa Billaba',
  'Derek Klivian',
  'Dexter Jettster',
  'Dineé Ellberger',
  'DJ',
  'Doctor Aphra',
  'Doctor Evazan',
  'Dogma',
  'Dormé',
  'Dr. Cylo',
  'Droidbait',
  'Droopy McCool',
  'Dryden Vos',
  'Dud Bolt',
  'Ebe E. Endocott',
  'Echuu Shen-Jon',
  'Eeth Koth',
  'Eighth Brother',
  'Eirtaé',
  'Eli Vanto',
  'Ellé',
  'Ello Asty',
  'Embo',
  'Eneb Ray',
  'Enfys Nest',
  'EV-9D9',
  'Evaan Verlaine',
  'Even Piell',
  'Ezra Bridger',
  'Faro Argyus',
  'Feral',
  'Fifth Brother',
  'Finis Valorum',
  'Finn',
  'Fives',
  'FN-1824',
  'FN-2003',
  'Fodesinbeed Annodue',
  'Fulcrum',
  'FX-7',
  'GA-97',
  'Galen Erso',
  'Gallius Rax',
  'Garazeb "Zeb" Orrelios',
  'Gardulla the Hutt',
  'Garrick Versio',
  'Garven Dreis',
  'Gavyn Sykes',
  'Gideon Hask',
  'Gizor Dellso',
  'Gonk droid',
  'Grand Inquisitor',
  'Greeata Jendowanian',
  'Greedo',
  'Greer Sonnel',
  'Grievous',
  'Grummgar',
  'Gungi',
  'Hammerhead',
  'Han Solo',
  'Harter Kalonia',
  'Has Obbit',
  'Hera Syndulla',
  'Hevy',
  'Hondo Ohnaka',
  'Huyang',
  'Iden Versio',
  'IG-88',
  'Ima-Gun Di',
  'Inquisitors',
  'Inspector Thanoth',
  'Jabba',
  'Jacen Syndulla',
  'Jan Dodonna',
  'Jango Fett',
  'Janus Greejatus',
  'Jar Jar Binks',
  'Jas Emari',
  'Jaxxon',
  'Jek Tono Porkins',
  'Jeremoch Colton',
  'Jira',
  'Jobal Naberrie',
  'Jocasta Nu',
  'Joclad Danva',
  'Joh Yowza',
  'Jom Barell',
  'Joph Seastriker',
  'Jova Tarkin',
  'Jubnuk',
  'Jyn Erso',
  'K-2SO',
  'Kanan Jarrus',
  'Karbin',
  'Karina the Great',
  'Kes Dameron',
  'Ketsu Onyo',
  'Ki-Adi-Mundi',
  'King Katuunko',
  'Kit Fisto',
  'Kitster Banai',
  'Klaatu',
  'Klik-Klak',
  'Korr Sella',
  'Kylo Ren',
  'L3-37',
  'Lama Su',
  'Lando Calrissian',
  'Lanever Villecham',
  'Leia Organa',
  'Letta Turmond',
  'Lieutenant Kaydel Ko Connix',
  'Lieutenant Thire',
  'Lobot',
  'Logray',
  'Lok Durd',
  'Longo Two-Guns',
  'Lor San Tekka',
  'Lorth Needa',
  'Lott Dod',
  'Luke Skywalker',
  'Lumat',
  'Luminara Unduli',
  'Lux Bonteri',
  'Lyn Me',
  'Lyra Erso',
  'Mace Windu',
  'Malakili',
  'Mama the Hutt',
  'Mars Guo',
  'Mas Amedda',
  'Mawhonic',
  'Max Rebo',
  'Maximilian Veers',
  'Maz Kanata',
  'ME-8D9',
  'Meena Tills',
  'Mercurial Swift',
  'Mina Bonteri',
  'Miraj Scintel',
  'Mister Bones',
  'Mod Terrik',
  'Moden Canady',
  'Mon Mothma',
  'Moradmin Bast',
  'Moralo Eval',
  'Morley',
  'Mother Talzin',
  'Nahdar Vebb',
  'Nahdonnis Praji',
  'Nien Nunb',
  'Niima the Hutt',
  'Nines',
  'Norra Wexley',
  'Nute Gunray',
  'Nuvo Vindi',
  'Obi-Wan Kenobi',
  'Odd Ball',
  'Ody Mandrell',
  'Omi',
  'Onaconda Farr',
  'Oola',
  'OOM-9',
  'Oppo Rancisis',
  'Orn Free Taa',
  'Oro Dassyne',
  'Orrimarko',
  'Osi Sobeck',
  'Owen Lars',
  'Pablo-Jill',
  'Padmé Amidala',
  'Pagetti Rook',
  'Paige Tico',
  'Paploo',
  'Petty Officer Thanisson',
  'Pharl McQuarrie',
  'Plo Koon',
  'Po Nudo',
  'Poe Dameron',
  'Poggle the Lesser',
  'Pong Krell',
  'Pooja Naberrie',
  'PZ-4CO',
  'Quarrie',
  'Quay Tolsite',
  'Queen Apailana',
  'Queen Jamillia',
  'Queen Neeyutnee',
  'Qui-Gon Jinn',
  'Quiggold',
  'Quinlan Vos',
  'R2-D2',
  'R2-KT',
  'R3-S6',
  'R4-P17',
  'R5-D4',
  'RA-7',
  'Rabé',
  'Rako Hardeen',
  'Ransolm Casterfo',
  'Rappertunie',
  'Ratts Tyerell',
  'Raymus Antilles',
  'Ree-Yees',
  'Reeve Panzoro',
  'Rey',
  'Ric Olié',
  'Riff Tamson',
  'Riley',
  'Rinnriyin Di',
  'Rio Durant',
  'Rogue Squadron',
  'Romba',
  'Roos Tarpals',
  'Rose Tico',
  'Rotta the Hutt',
  'Rukh',
  'Rune Haako',
  'Rush Clovis',
  'Ruwee Naberrie',
  'Ryoo Naberrie',
  'Sabé',
  'Sabine Wren',
  'Saché',
  'Saelt-Marae',
  'Saesee Tiin',
  'Salacious B. Crumb',
  'San Hill',
  'Sana Starros',
  'Sarco Plank',
  'Sarkli',
  'Satine Kryze',
  'Savage Opress',
  'Sebulba',
  'Senator Organa',
  'Sergeant Kreel',
  'Seventh Sister',
  'Shaak Ti',
  'Shara Bey',
  'Shmi Skywalker',
  'Shu Mai',
  'Sidon Ithano',
  'Sifo-Dyas',
  'Sim Aloo',
  'Siniir Rath Velus',
  'Sio Bibble',
  'Sixth Brother',
  'Slowen Lo',
  'Sly Moore',
  'Snaggletooth',
  'Snap Wexley',
  'Snoke',
  'Sola Naberrie',
  'Sora Bulq',
  'Strono Tuggs',
  'Sy Snootles',
  'Tallissan Lintra',
  'Tarfful',
  'Tasu Leech',
  'Taun We',
  'TC-14',
  'Tee Watt Kaa',
  'Teebo',
  'Teedo',
  'Teemto Pagalies',
  'Temiri Blagg',
  'Tessek',
  'Tey How',
  'Thane Kyrell',
  'The Bendu',
  'The Smuggler',
  'Thrawn',
  'Tiaan Jerjerrod',
  'Tion Medon',
  'Tobias Beckett',
  'Tulon Voidgazer',
  'Tup',
  'U9-C4',
  'Unkar Plutt',
  'Val Beckett',
  'Vanden Willard',
  'Vice Admiral Amilyn Holdo',
  'Vober Dand',
  'WAC-47',
  'Wag Too',
  'Wald',
  'Walrus Man',
  'Warok',
  'Wat Tambor',
  'Watto',
  'Wedge Antilles',
  'Wes Janson',
  'Wicket W. Warrick',
  'Wilhuff Tarkin',
  'Wollivan',
  'Wuher',
  'Wullf Yularen',
  'Xamuel Lennox',
  'Yaddle',
  'Yarael Poof',
  'Yoda',
  'Zam Wesell',
  'Zev Senesca',
  'Ziro the Hutt',
  'Zuckuss',
];

export default MentionExample;
