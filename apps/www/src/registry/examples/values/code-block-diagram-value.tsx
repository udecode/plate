/** @jsxRuntime classic */
/** @jsx jsx */
import { jsx } from 'platejs/test';
import type { NodeJSON } from 'platejs';

jsx;

export const codeBlockDiagramValue: readonly NodeJSON[] = (
  <fragment>
    <hheading level={2}>Checkout Service Architecture</hheading>
    <hp>
      Each diagram draws below its source. Switch a block between Code, Preview,
      and Both from its header.
    </hp>
    <hcodeblock language="mermaid">
      {'graph LR\n'}
      {'  Client[Web client] --> Gateway[API gateway]\n'}
      {'  Gateway --> Session{Session valid?}\n'}
      {'  Session -->|Yes| Orders[Orders service]\n'}
      {'  Session -->|No| Login[Sign-in page]\n'}
      {'  Orders --> Ledger[Payment ledger]'}
    </hcodeblock>
    <hcodeblock language="graphviz">
      {'digraph release {\n'}
      {'  rankdir=LR;\n'}
      {'  build -> test -> staging -> production;\n'}
      {'  test -> build [label="fix"];\n'}
      {'  production -> staging [label="rollback"];\n'}
      {'}'}
    </hcodeblock>
    <hcodeblock language="flowchart">
      {'alert=>start: Latency alert\n'}
      {'inspect=>operation: Compare last deploy\n'}
      {'regressed=>condition: Release regressed?\n'}
      {'rollback=>operation: Roll back\n'}
      {'closed=>end: Close incident\n'}
      {'alert->inspect->regressed\n'}
      {'regressed(yes)->rollback->closed\n'}
      {'regressed(no)->closed'}
    </hcodeblock>
    <hp>
      This demo installs no PlantUML renderer, so the PlantUML block below stays
      an ordinary code block. Add one built with your own PlantUML server to
      draw it.
    </hp>
    <hcodeblock language="plantuml">
      {'@startuml\n'}
      {'Checkout -> Payments: Authorize card\n'}
      {'Payments --> Checkout: Authorization ID\n'}
      {'@enduml'}
    </hcodeblock>
    <hp>Code blocks in other languages stay as they are:</hp>
    <hcodeblock language="typescript">
      {
        'const renderers = [mermaidRenderer, graphvizRenderer, flowchartRenderer];'
      }
    </hcodeblock>
  </fragment>
);
