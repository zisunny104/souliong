<?php
/** Render project exhibit markup using a limited HTML vocabulary. */
function souliong_exhibit_html(mixed $source): string
{
    if (!is_string($source) || trim($source) === '' || strlen($source) > 24000 || !class_exists(DOMDocument::class)) {
        return '';
    }

    $doc = new DOMDocument();
    if (!@$doc->loadHTML('<!doctype html><html><head><meta charset="utf-8"></head><body>' . $source . '</body></html>', LIBXML_NONET)) {
        return '';
    }

    $escape = static fn(string $text): string => htmlspecialchars($text, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
    $tags = array_fill_keys(['section', 'div', 'details', 'summary', 'h2', 'h3', 'h4', 'p', 'span', 'strong', 'em', 'ul', 'ol', 'li', 'a', 'img', 'br', 'hr'], true);
    $url = static function (string $value): string {
        $value = trim($value);
        if ($value === '' || preg_match('/[\x00-\x20\x7f]/', $value) || str_contains($value, '\\')) {
            return '';
        }
        if (preg_match('~^(?:https?://[^/]+|/(?!/)|[?#])~i', $value)) {
            return $value;
        }
        return '';
    };

    $render = static function (DOMNode $node, int $depth = 0) use (&$render, $escape, $tags, $url): string {
        if ($node instanceof DOMText) {
            return $escape($node->data);
        }
        if (!$node instanceof DOMElement || $depth >= 24 || !isset($tags[$node->tagName])) {
            return '';
        }

        $tag = $node->tagName;
        $attrs = [];
        $classes = preg_split('/\s+/', $node->getAttribute('class'), -1, PREG_SPLIT_NO_EMPTY);
        $classes = array_filter($classes, static fn(string $class): bool => (bool)preg_match('/^exhibit-[a-z0-9_-]{1,40}$/D', $class));
        if ($classes) {
            $attrs['class'] = implode(' ', $classes);
        }
        if ($tag === 'details' && preg_match('/^exhibit-[a-z0-9_-]{1,40}$/D', $node->getAttribute('name'))) {
            $attrs['name'] = $node->getAttribute('name');
        }
        if ($tag === 'span' && preg_match('/^[a-z0-9_-]{1,64}$/D', $node->getAttribute('data-exhibit-category'))) {
            $attrs['data-exhibit-category'] = $node->getAttribute('data-exhibit-category');
        }
        if ($tag === 'a') {
            $href = $url($node->getAttribute('href'));
            if ($href !== '') {
                $attrs['href'] = $href;
                $attrs['rel'] = 'noopener noreferrer';
            }
        }
        if ($tag === 'img') {
            $src = $url($node->getAttribute('src'));
            if ($src === '') {
                return '';
            }
            $attrs['src'] = $src;
            $attrs['alt'] = $node->getAttribute('alt');
            $attrs['loading'] = 'lazy';
            $attrs['referrerpolicy'] = 'no-referrer';
        }

        $html = '<' . $tag;
        foreach ($attrs as $name => $value) {
            $html .= ' ' . $name . '="' . $escape($value) . '"';
        }
        $html .= '>';
        if (in_array($tag, ['img', 'br', 'hr'], true)) {
            return $html;
        }
        foreach ($node->childNodes as $child) {
            $html .= $render($child, $depth + 1);
        }
        return $html . '</' . $tag . '>';
    };

    $html = '';
    $body = $doc->getElementsByTagName('body')->item(0);
    if ($body) {
        foreach ($body->childNodes as $child) {
            $html .= $render($child);
        }
    }
    return trim($html);
}
