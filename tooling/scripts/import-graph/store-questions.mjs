import fs from 'node:fs';
import path from 'node:path';

import {
  decodeText,
  nativeRealpath,
  PATH_ANSWER_KINDS,
  sha1,
  statOf,
} from './store-fs.mjs';

export const createQuestionRecorder = ({
  cachedStat,
  fromRelative,
  isFile,
  loadTypeScript,
  readCompilerOptions,
  root,
  toRelative,
}) => {
  const texts = new Map();
  const realDirectories = new Map();
  const getStat = cachedStat ?? statOf;
  // fs.realpathSync, sharing each directory's real path across files.
  const realpath = (file) => {
    const parent = path.dirname(file);
    if (parent === file || fs.lstatSync(file).isSymbolicLink()) {
      return fs.realpathSync(file);
    }
    if (!realDirectories.has(parent)) {
      realDirectories.set(parent, realpath(parent));
    }
    return path.join(realDirectories.get(parent), path.basename(file));
  };

  // Each file system question resolution asks, answered as TypeScript's
  // system host or this module's own read answers it.
  const questions = {
    directory: (file) => getStat(file)?.isDirectory() ?? false,
    exists: (file) => Boolean(getStat(file)),
    file: (file) => getStat(file)?.isFile() ?? false,
    isFile: cachedStat ? (file) => getStat(file)?.isFile() ?? false : isFile,
    nativeRealpath,
    read: (file) => {
      let bytes;
      try {
        bytes = fs.readFileSync(file);
      } catch {
        return null;
      }
      texts.set(file, decodeText(bytes));
      return sha1(bytes);
    },
    realpath,
  };

  const answers = new Map();
  let asked;
  const ask = (key, kind, file) => {
    asked?.add(key);
    if (!answers.has(key)) answers.set(key, questions[kind](file));
    return answers.get(key);
  };
  const askNew = (kind, file) => ask(`${kind}\0${file}`, kind, file);

  let host;
  const recordingHost = () => {
    const { sys } = loadTypeScript();
    host ??= {
      directoryExists: (file) => askNew('directory', file),
      fileExists: (file) => askNew('file', file),
      getCurrentDirectory: () => root,
      readFile: (file) =>
        askNew('read', file) === null ? undefined : texts.get(file),
      realpath: (file) => askNew('nativeRealpath', file),
      useCaseSensitiveFileNames: sys.useCaseSensitiveFileNames,
    };
    return host;
  };

  // A directory's options come from questions that its first resolution asks,
  // so every later resolution from it asks them again.
  const configs = new Map();
  const io = {
    exists: (file) => askNew('exists', file),
    get host() {
      return recordingHost();
    },
    isFile: (file) => askNew('isFile', file),
    options: (fromDirectory) => {
      if (!configs.has(fromDirectory)) {
        const outer = asked;
        asked = new Set();
        const ts = loadTypeScript();
        const configPath = ts.findConfigFile(
          fromDirectory,
          recordingHost().fileExists
        );
        const options = readCompilerOptions(ts, configPath, recordingHost());
        configs.set(fromDirectory, { asked, options });
        asked = outer;
      }
      const config = configs.get(fromDirectory);
      for (const key of config.asked) asked.add(key);
      return config.options;
    },
    realpath: (file) => askNew('realpath', file),
  };

  const isValidSharedQuestion = (question) =>
    Array.isArray(question) &&
    question.length === 3 &&
    Object.hasOwn(questions, question[0]) &&
    typeof question[1] === 'string';

  const createSharedValidator = (storedSharedQuestions) => {
    const sharedHolding = [];
    return (index) => {
      if (!Number.isInteger(index)) return false;
      if (sharedHolding[index] === undefined) {
        sharedHolding[index] = false;
        const question = storedSharedQuestions[index];
        if (isValidSharedQuestion(question)) {
          const [kind, relFile, expected] = question;
          const absFile = fromRelative(relFile);
          const key = `${kind}\0${absFile}`;
          try {
            const actual = ask(key, kind, absFile);
            if (PATH_ANSWER_KINDS.has(kind)) {
              if (
                typeof actual === 'string' &&
                toRelative(actual) === expected
              ) {
                sharedHolding[index] = true;
              }
            } else if (actual === expected) {
              sharedHolding[index] = true;
            }
          } catch {
            // A question that now throws has a different answer.
          }
        }
      }
      return sharedHolding[index];
    };
  };

  // Each stored local question's key while its answer still holds, else null.
  const createLocalValidator = (storedLocalQuestions) => {
    const localHolding = [];
    return (index) => {
      if (!Number.isInteger(index)) return null;
      if (localHolding[index] === undefined) {
        localHolding[index] = null;
        const question = storedLocalQuestions[index];
        if (Array.isArray(question) && Object.hasOwn(questions, question[0])) {
          const [kind, file, answer] = question;
          const key = `${kind}\0${file}`;
          try {
            if (typeof file === 'string' && ask(key, kind, file) === answer) {
              localHolding[index] = key;
            }
          } catch {
            // A question that now throws has a different answer.
          }
        }
      }
      return localHolding[index];
    };
  };

  const toSharedQuestions = (questionKeys) => {
    const tuples = [];
    for (const questionKey of questionKeys) {
      const sep = questionKey.indexOf('\0');
      const kind = questionKey.slice(0, sep);
      const file = questionKey.slice(sep + 1);
      const relFile = toRelative(file);
      if (relFile === null) return null;
      const answer = answers.get(questionKey);
      if (PATH_ANSWER_KINDS.has(kind)) {
        if (typeof answer !== 'string') return null;
        const relAnswer = toRelative(answer);
        if (relAnswer === null) return null;
        tuples.push([kind, relFile, relAnswer]);
      } else {
        tuples.push([kind, relFile, answer]);
      }
    }
    return tuples;
  };

  const record = (fn) => {
    asked = new Set();
    try {
      const result = fn(io);
      return { askedKeys: [...asked], result };
    } finally {
      asked = undefined;
    }
  };

  return {
    createLocalValidator,
    createSharedValidator,
    getAnswer: (questionKey) => answers.get(questionKey),
    isValidSharedQuestion,
    record,
    toSharedQuestions,
  };
};
