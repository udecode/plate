'use client';

import {
  SuggestionFormatTab,
  SuggestionPersistenceTab,
  SuggestionTableTab,
  SuggestionViewTab,
  SuggestionWorkspace,
} from './suggestion-demo-tabs';
import { createSuggestionDocument } from './values/suggestion-document';

export default function SuggestionDemo({
  defaultTab = 'basic',
}: {
  defaultTab?: 'basic' | 'format' | 'table' | 'view' | 'persistence';
}) {
  switch (defaultTab) {
    case 'format': {
      return <SuggestionFormatTab />;
    }
    case 'persistence': {
      return <SuggestionPersistenceTab />;
    }
    case 'table': {
      return <SuggestionTableTab />;
    }
    case 'view': {
      return <SuggestionViewTab />;
    }
    default: {
      return (
        <SuggestionWorkspace
          aria-label="Suggestions document"
          createDocument={createSuggestionDocument}
        />
      );
    }
  }
}
