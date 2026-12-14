import MarkdownIt from 'markdown-it';

const renderer = new MarkdownIt({ html: false, linkify: false });
renderer.disable('image');
renderer.validateLink = url => /^(?:https?:\/\/|mailto:|\/(?![\\/])|#)/i.test(url);
export const renderMarkdown = (markdown: string) => renderer.render(markdown);
