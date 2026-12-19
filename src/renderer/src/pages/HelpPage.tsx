// How to use Smurfy, in simple words. The text is docs/HOW_TO_USE.md, so there is only one to keep right.
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import guide from '../../../../docs/HOW_TO_USE.md?raw';

export function HelpPage() {
  return (
    <div className="guide selectable mx-auto w-full max-w-[760px] px-10 pt-10 pb-20">
      <Markdown remarkPlugins={[remarkGfm]} skipHtml>
        {guide}
      </Markdown>
    </div>
  );
}
