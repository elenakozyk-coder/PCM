"""HTML fragments use a server allowlist independently of the rich-text editor."""
import re
from html.parser import HTMLParser

import bleach

TAGS = {"p", "br", "strong", "b", "em", "i", "u", "s", "ul", "ol", "li", "h2", "h3", "blockquote", "a"}


def sanitize_html(value: str) -> str:
    result = bleach.clean(value, tags=TAGS, attributes={"a": ["href", "title"]}, protocols={"http", "https"}, strip=True, strip_comments=True)
    if len(result) > 20000:
        raise ValueError("Форматований опис перевищує 20 000 символів")
    return result


def plain_text(value: str) -> str:
    class Text(HTMLParser):
        def __init__(self):
            super().__init__(convert_charrefs=True)
            self.parts = []
        def handle_data(self, data):
            self.parts.append(data)
        def handle_endtag(self, tag):
            if tag in {"p", "li", "h2", "h3", "blockquote"}:
                self.parts.append("\n\n")
        def handle_starttag(self, tag, attrs):
            if tag == "br":
                self.parts.append("\n")
    parser = Text()
    parser.feed(value)
    return re.sub(r"\n{3,}", "\n\n", "".join(parser.parts)).strip()
