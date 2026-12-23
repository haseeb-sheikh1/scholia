import { visit } from 'unist-util-visit';

export default function rehypeEditorialFigures() {
  return (tree) => {
    visit(tree, 'element', (node, index, parent) => {
      if (!parent || typeof index !== 'number') return;
      if (node.tagName !== 'p') return;
      if (node.children.length !== 1) return;

      const image = node.children[0];
      if (image.type !== 'element' || image.tagName !== 'img') return;

      const title = image.properties?.title;
      const caption =
        typeof title === 'string' && title.trim().length > 0
          ? title.trim()
          : '';

      const figureChildren = [
        {
          type: 'element',
          tagName: 'div',
          properties: { className: ['editorial-figure__frame'] },
          children: [
            {
              ...image,
              properties: {
                ...image.properties,
                className: ['editorial-figure__img'],
                loading: 'lazy',
              },
            },
          ],
        },
      ];

      if (caption) {
        figureChildren.push({
          type: 'element',
          tagName: 'figcaption',
          properties: { className: ['editorial-figure__caption'] },
          children: [{ type: 'text', value: caption }],
        });
      }

      parent.children[index] = {
        type: 'element',
        tagName: 'figure',
        properties: {
          className: ['editorial-figure', 'editorial-figure--wide'],
        },
        children: figureChildren,
      };
    });
  };
}
