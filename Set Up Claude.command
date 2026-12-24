#!/bin/zsh
set -eu
cd "$(dirname "$0")"
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
print 'This saves your Anthropic API key in your Mac login Keychain for the bookshelf.'
print 'Get a developer key at https://platform.claude.com/keys/api-keys'
print 'Your key is hidden as you type. Press Return with no key to cancel.'
read -rs "book_key?Anthropic API key: "
print
if [[ -z "$book_key" ]]; then exit 0; fi
print -rn -- "$book_key" | node recommendations/claude-key.mjs
unset book_key
print 'Refresh the bookshelf and Claude will rank the picks. Each ranking is one paid API request.'
