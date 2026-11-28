/**
 * Code panel languages: the compiler accepts a language when it is defined
 * here (core) or by an enabled pack, and the browser colours it with the same
 * definition. A language is its keywords (matched ignoring case) and a
 * comment pattern; any name followed by "(" is coloured as a function.
 */
export type LanguageDef = { keywords: readonly string[]; comment?: string };

const words = (text: string) => text.split(/\s+/).filter(Boolean);

const C_LIKE = String.raw`//[^\n]*|/\*.*?(?:\*/|$)`;
const JS = `break case catch class const continue debugger default delete do else export extends finally for function if import in
  instanceof let new return super switch this throw try typeof var void while with yield async await of null undefined true false`;

export const CORE_LANGUAGES: Record<string, LanguageDef> = {
  text: { keywords: [] },
  sql: {
    keywords: words(`select from where join left right inner outer full cross on group by
    having order limit offset as and or not in is null distinct case when then
    else end with union all over partition desc asc like between exists
    insert into update set delete values`),
    comment: '--[^\\n]*',
  },
  python: {
    keywords: words(`import from as def return if elif else for while in and or not is none
    true false lambda with`),
    comment: '#[^\\n]*',
  },
  r: {
    keywords: words(`if else for while repeat function return in next break true false null na
    library`),
    comment: '#[^\\n]*',
  },
  javascript: { keywords: words(JS), comment: C_LIKE },
  typescript: { keywords: words(`${JS} interface type enum implements private public protected readonly keyof as satisfies declare`), comment: C_LIKE },
  json: { keywords: words('true false null') },
  bash: { keywords: words('if then else elif fi for while do done case esac in function return export local echo'), comment: '#[^\\n]*' },
  java: {
    keywords: words(`abstract boolean break byte case catch char class continue default do double else enum extends final finally float for if
    implements import instanceof int interface long new null package private protected public return short static super switch this throw
    throws try void while true false var record`),
    comment: C_LIKE,
  },
  go: {
    keywords: words(`break case chan const continue default defer else fallthrough for func go goto if import interface map package range
    return select struct switch type var nil true false`),
    comment: C_LIKE,
  },
  rust: {
    keywords: words(`as break const continue crate else enum extern false fn for if impl in let loop match mod move mut pub ref return self
    static struct super trait true type unsafe use where while async await dyn`),
    comment: C_LIKE,
  },
  csharp: {
    keywords: words(`abstract as base bool break case catch class const continue decimal default delegate do double else enum false finally
    float for foreach if in int interface internal is namespace new null object out override private protected public readonly ref return
    static string struct switch this throw true try using var void while async await`),
    comment: C_LIKE,
  },
  cpp: {
    keywords: words(`auto bool break case catch char class const continue default delete do double else enum false float for if include int
    long namespace new nullptr private protected public return short sizeof static struct switch template this throw true try typedef using
    virtual void while std`),
    comment: C_LIKE,
  },
};

/** Spreadsheet formula languages, with the data pack: functions are coloured as functions. */
export const DATA_LANGUAGES: Record<string, LanguageDef> = {
  // Excel has no comments.
  excel: { keywords: words('true false') },
  dax: { keywords: words('var return true false in not and or asc desc'), comment: '//[^\\n]*|--[^\\n]*' },
};
