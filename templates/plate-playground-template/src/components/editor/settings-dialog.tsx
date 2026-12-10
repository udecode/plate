'use client';

/* DEMO ONLY, DO NOT USE IN PRODUCTION */

import { cn } from 'cn';
import { ExternalLinkIcon, Eye, EyeOff, Settings } from 'lucide-react';
import * as React from 'react';
import { PlateAiIcon } from '@/components/editor/plate-ai-icon';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import {
  AI_MODEL_CATALOG,
  DEFAULT_AI_MODEL_ID,
  getAIConfig,
  resolveAiGatewayModelId,
  setAIConfig,
} from './ai-config';

type Model = {
  label: string;
  value: string;
};

export const models: Model[] = AI_MODEL_CATALOG.filter(
  (model) => model.id !== DEFAULT_AI_MODEL_ID
).map(({ gatewayModelId, label }) => ({ label, value: gatewayModelId }));

export const AI_SETTINGS_OPEN_EVENT = 'editor-ai-settings-open';

export function SettingsDialog({
  trigger,
}: {
  trigger?: React.ReactElement;
} = {}) {
  const modelInputId = React.useId();
  const [tempModel, setTempModel] = React.useState(() =>
    resolveAiGatewayModelId(getAIConfig().model)
  );
  const [tempKeys, setTempKeys] = React.useState<Record<string, string>>(
    () => ({ aiGatewayApiKey: getAIConfig().apiKey })
  );
  const [showKey, setShowKey] = React.useState<Record<string, boolean>>({});
  const [open, setOpen] = React.useState(false);
  const handleOpenChange = React.useCallback((nextOpen: boolean) => {
    if (nextOpen) {
      const config = getAIConfig();
      setTempKeys({ aiGatewayApiKey: config.apiKey });
      setTempModel(resolveAiGatewayModelId(config.model));
    }
    setOpen(nextOpen);
  }, []);

  React.useEffect(() => {
    const onOpen = () => handleOpenChange(true);

    window.addEventListener(AI_SETTINGS_OPEN_EVENT, onOpen);

    return () => {
      window.removeEventListener(AI_SETTINGS_OPEN_EVENT, onOpen);
    };
  }, [handleOpenChange]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();

    setAIConfig({
      apiKey: tempKeys.aiGatewayApiKey,
      model: tempModel,
    });

    setOpen(false);
  };

  const toggleKeyVisibility = (key: string) => {
    setShowKey((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const renderApiKeyInput = (service: string, label: string) => (
    <div className="relative focus-within:[&>div>label]:pointer-events-none focus-within:[&>div>label]:top-0 focus-within:[&>div>label]:cursor-default focus-within:[&>div>label]:font-medium focus-within:[&>div>label]:text-foreground focus-within:[&>div>label]:text-xs">
      <div className="flex items-center justify-between">
        <label
          className="absolute top-1/2 block -translate-y-1/2 cursor-text px-1 text-muted-foreground/70 text-sm transition-[top,font-size,color] has-[+input:not(:placeholder-shown)]:pointer-events-none has-[+input:not(:placeholder-shown)]:top-0 has-[+input:not(:placeholder-shown)]:cursor-default has-[+input:not(:placeholder-shown)]:font-medium has-[+input:not(:placeholder-shown)]:text-foreground has-[+input:not(:placeholder-shown)]:text-xs"
          htmlFor={label}
        >
          <span className="inline-flex bg-background px-2">{label}</span>
        </label>
        <Button
          size="icon"
          variant="ghost"
          className="absolute end-[28px] top-0 h-full"
          render={
            <a
              aria-label={`Get ${label}`}
              className="flex items-center"
              href="https://vercel.com/docs/ai-gateway"
              rel="noopener noreferrer"
              target="_blank"
            />
          }
        >
          <ExternalLinkIcon className="size-4" />
          <span className="sr-only">Get {label}</span>
        </Button>
      </div>

      <Input
        id={label}
        className="pe-10"
        value={tempKeys[service]}
        onChange={(e) => {
          setTempKeys((prev) => ({ ...prev, [service]: e.target.value }));
        }}
        placeholder=""
        data-1p-ignore
        type={showKey[service] ? 'text' : 'password'}
      />
      <Button
        size="icon"
        variant="ghost"
        className="absolute end-0 top-0 h-full"
        onClick={() => {
          toggleKeyVisibility(service);
        }}
        type="button"
      >
        {showKey[service] ? (
          <EyeOff className="size-4" />
        ) : (
          <Eye className="size-4" />
        )}
        <span className="sr-only">
          {showKey[service] ? 'Hide' : 'Show'} {label}
        </span>
      </Button>
    </div>
  );

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger
        render={
          trigger ?? (
            <Button
              aria-label="AI Settings"
              size="icon"
              variant="default"
              className={cn(
                'group fixed end-4 bottom-4 z-50 size-10 overflow-hidden',
                'rounded-full shadow-md hover:shadow-lg print:hidden'
              )}
            >
              <Settings className="size-4" />
            </Button>
          )
        }
      />
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="text-xl">Settings</DialogTitle>
          <DialogDescription>
            Configure your API keys and preferences.
          </DialogDescription>
        </DialogHeader>

        <form className="space-y-10" onSubmit={handleSubmit}>
          {/* AI Settings Group */}
          <div className="space-y-4">
            <div className="flex items-center gap-2">
              <div className="flex size-8 items-center justify-center rounded-full bg-muted text-foreground">
                <PlateAiIcon className="size-4" />
              </div>
              <h4 className="font-semibold">AI</h4>
            </div>

            <div className="space-y-4">
              {renderApiKeyInput('aiGatewayApiKey', 'AI Gateway API Key')}

              <div className="relative">
                <label
                  className="absolute start-1 top-0 z-10 block -translate-y-1/2 bg-background px-2 font-medium text-foreground text-xs"
                  htmlFor={modelInputId}
                >
                  Model
                </label>
                <Input
                  id={modelInputId}
                  list={`${modelInputId}-presets`}
                  maxLength={80}
                  onChange={(event) => setTempModel(event.target.value)}
                  pattern="[a-z0-9._\-]+/[a-z0-9._:\-]+"
                  placeholder="provider/model"
                  required
                  spellCheck={false}
                  title="Enter a gateway model ID in provider/model format."
                  value={tempModel}
                />
                <datalist id={`${modelInputId}-presets`}>
                  {models.map((model) => (
                    <option key={model.value} value={model.value}>
                      {model.label}
                    </option>
                  ))}
                </datalist>
              </div>
            </div>
          </div>

          <Button size="lg" className="w-full" type="submit">
            Save changes
          </Button>
        </form>

        <p className="text-muted-foreground text-sm">
          Not stored anywhere. Used only for current session requests.
        </p>
      </DialogContent>
    </Dialog>
  );
}
