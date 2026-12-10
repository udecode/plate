'use client';

/* DEMO ONLY, DO NOT USE IN PRODUCTION */

import { cn } from 'cn';
import {
  Check,
  ChevronsUpDown,
  ExternalLinkIcon,
  Eye,
  EyeOff,
  Settings,
} from 'lucide-react';
import * as React from 'react';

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
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/registry/components/editor/command';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';

import {
  AI_MODEL_CATALOG,
  DEFAULT_AI_MODEL_ID,
  DEFAULT_GATEWAY_MODEL,
  getAIConfig,
  resolveAiGatewayModelId,
  setAIConfig,
} from './ai-config';

type Model = {
  label: string;
  value: string;
};

const GATEWAY_MODELS_URL = 'https://ai-gateway.vercel.sh/v1/models';
const GATEWAY_MODELS_CACHE_KEY = 'editor-ai-gateway-models:v1';
const GATEWAY_MODELS_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const GATEWAY_MODELS_RETRY_MS = 60 * 1000;
const GATEWAY_MODELS_TIMEOUT_MS = 5000;
const MAX_MODEL_ID_LENGTH = 80;
const MAX_VISIBLE_GATEWAY_MODELS = 60;
const GATEWAY_MODEL_ID_REGEX = /^[a-z0-9._-]+\/[a-z0-9._:-]+$/;

export const models: Model[] = AI_MODEL_CATALOG.map(({ id, label }) => ({
  label,
  value: id,
}));

const PRESET_MODEL_VALUES = new Set(models.map((model) => model.value));

const normalizeModelInput = (value: string) => value.trim().toLowerCase();

const isValidGatewayModelId = (value: string) =>
  value.length > 0 &&
  value.length <= MAX_MODEL_ID_LENGTH &&
  GATEWAY_MODEL_ID_REGEX.test(value);

const readConfigModel = () => {
  const raw = getAIConfig().model.trim();

  if (!raw || raw === DEFAULT_AI_MODEL_ID) return DEFAULT_AI_MODEL_ID;

  return resolveAiGatewayModelId(raw).toLowerCase();
};

let cachedGatewayModels: Model[] | null = null;
let gatewayModelsPromise: Promise<Model[]> | null = null;
let lastGatewayFetchFailureAt = 0;

const parseGatewayModels = (entries: unknown): Model[] => {
  if (!Array.isArray(entries)) return [];

  const seen = new Set(PRESET_MODEL_VALUES);
  const parsed: Model[] = [];

  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue;

    const record = entry as Record<string, unknown>;
    const id = typeof record.id === 'string' ? record.id.trim() : '';

    if (
      record.type !== 'language' ||
      !isValidGatewayModelId(id) ||
      seen.has(id)
    ) {
      continue;
    }

    seen.add(id);
    const name =
      typeof record.name === 'string' && record.name.trim()
        ? record.name.trim()
        : id;

    parsed.push({ label: name, value: id });
  }

  parsed.sort((a, b) => a.value.localeCompare(b.value));

  return parsed;
};

const readStoredGatewayModels = (): Model[] | null => {
  if (typeof window === 'undefined') return null;

  try {
    const raw = window.localStorage.getItem(GATEWAY_MODELS_CACHE_KEY);

    if (!raw) return null;

    const parsed = JSON.parse(raw) as {
      cachedAt?: unknown;
      models?: unknown;
    };

    if (
      typeof parsed.cachedAt !== 'number' ||
      Date.now() - parsed.cachedAt >= GATEWAY_MODELS_CACHE_TTL_MS ||
      !Array.isArray(parsed.models)
    ) {
      return null;
    }

    const seen = new Set(PRESET_MODEL_VALUES);
    const list: Model[] = [];

    for (const item of parsed.models) {
      if (!item || typeof item !== 'object') continue;

      const record = item as Record<string, unknown>;
      const value = typeof record.value === 'string' ? record.value : '';
      const label = typeof record.label === 'string' ? record.label : value;

      if (!isValidGatewayModelId(value) || seen.has(value)) continue;

      seen.add(value);
      list.push({ label, value });
    }

    return list.length > 0 ? list : null;
  } catch {
    return null;
  }
};

const writeStoredGatewayModels = (list: Model[]) => {
  if (typeof window === 'undefined' || list.length === 0) return;

  try {
    window.localStorage.setItem(
      GATEWAY_MODELS_CACHE_KEY,
      JSON.stringify({ cachedAt: Date.now(), models: list })
    );
  } catch {
    // Ignore storage quota or private-mode failures.
  }
};

const loadGatewayModels = (): Promise<Model[]> => {
  if (cachedGatewayModels) return Promise.resolve(cachedGatewayModels);

  const stored = readStoredGatewayModels();

  if (stored) {
    cachedGatewayModels = stored;

    return Promise.resolve(stored);
  }

  if (gatewayModelsPromise) return gatewayModelsPromise;

  if (Date.now() - lastGatewayFetchFailureAt < GATEWAY_MODELS_RETRY_MS) {
    return Promise.resolve([]);
  }

  const controller = new AbortController();
  const timeout = globalThis.setTimeout(() => {
    controller.abort();
  }, GATEWAY_MODELS_TIMEOUT_MS);

  gatewayModelsPromise = fetch(GATEWAY_MODELS_URL, {
    cache: 'force-cache',
    signal: controller.signal,
  })
    .then(async (response) => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`);

      const payload = (await response.json()) as { data?: unknown };
      const parsed = parseGatewayModels(payload.data);

      cachedGatewayModels = parsed;
      writeStoredGatewayModels(parsed);

      return parsed;
    })
    .catch(() => {
      lastGatewayFetchFailureAt = Date.now();

      return [];
    })
    .finally(() => {
      globalThis.clearTimeout(timeout);
      gatewayModelsPromise = null;
    });

  return gatewayModelsPromise;
};

export const AI_SETTINGS_OPEN_EVENT = 'editor-ai-settings-open';

export function SettingsDialog({
  trigger,
}: {
  trigger?: React.ReactElement;
} = {}) {
  const modelTriggerId = React.useId();
  const modelOptionsId = React.useId();
  const [tempModel, setTempModel] = React.useState(readConfigModel);
  const [tempKeys, setTempKeys] = React.useState<Record<string, string>>(
    () => ({ aiGatewayApiKey: getAIConfig().apiKey })
  );
  const [showKey, setShowKey] = React.useState<Record<string, boolean>>({});
  const [open, setOpen] = React.useState(false);
  const [openModel, setOpenModel] = React.useState(false);
  const [modelQuery, setModelQuery] = React.useState('');
  const [gatewayModels, setGatewayModels] = React.useState<Model[]>(
    () => cachedGatewayModels ?? []
  );

  const handleOpenChange = React.useCallback((nextOpen: boolean) => {
    if (nextOpen) {
      setTempKeys({ aiGatewayApiKey: getAIConfig().apiKey });
      setTempModel(readConfigModel());
    }
    setOpenModel(false);
    setModelQuery('');
    setOpen(nextOpen);
  }, []);

  React.useEffect(() => {
    const onOpen = () => handleOpenChange(true);

    window.addEventListener(AI_SETTINGS_OPEN_EVENT, onOpen);

    return () => {
      window.removeEventListener(AI_SETTINGS_OPEN_EVENT, onOpen);
    };
  }, [handleOpenChange]);

  React.useEffect(() => {
    if (!openModel || gatewayModels.length > 0) return undefined;

    let cancelled = false;

    void loadGatewayModels().then((loaded) => {
      if (!cancelled && loaded.length > 0) {
        setGatewayModels(loaded);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [gatewayModels.length, openModel]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();

    const normalizedModel =
      tempModel === DEFAULT_AI_MODEL_ID
        ? DEFAULT_AI_MODEL_ID
        : normalizeModelInput(tempModel);
    const nextModel =
      normalizedModel === DEFAULT_AI_MODEL_ID ||
      isValidGatewayModelId(normalizedModel)
        ? normalizedModel
        : DEFAULT_AI_MODEL_ID;

    setAIConfig({
      apiKey: tempKeys.aiGatewayApiKey,
      model: nextModel,
    });

    setOpen(false);
  };

  const toggleKeyVisibility = (key: string) => {
    setShowKey((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const normalizedQuery = normalizeModelInput(modelQuery);
  const selectedModel =
    models.find((m) => m.value === tempModel) ??
    gatewayModels.find((m) => m.value === tempModel);

  const filteredPresets = models.filter(
    (model) =>
      !normalizedQuery ||
      model.label.toLowerCase().includes(normalizedQuery) ||
      model.value.toLowerCase().includes(normalizedQuery) ||
      (model.value === DEFAULT_AI_MODEL_ID &&
        DEFAULT_GATEWAY_MODEL.includes(normalizedQuery))
  );

  const filteredGatewayModels = gatewayModels
    .filter(
      (model) =>
        !normalizedQuery ||
        model.label.toLowerCase().includes(normalizedQuery) ||
        model.value.toLowerCase().includes(normalizedQuery)
    )
    .slice(0, MAX_VISIBLE_GATEWAY_MODELS);

  const hasExactCatalogMatch =
    Boolean(normalizedQuery) &&
    (models.some((m) => m.value === normalizedQuery) ||
      gatewayModels.some((m) => m.value === normalizedQuery));

  const canUseCustomModel =
    Boolean(normalizedQuery) &&
    isValidGatewayModelId(normalizedQuery) &&
    !hasExactCatalogMatch;

  const showActiveCustomModel =
    !normalizedQuery &&
    tempModel !== DEFAULT_AI_MODEL_ID &&
    !selectedModel &&
    isValidGatewayModelId(tempModel);

  const selectModel = (value: string) => {
    setTempModel(value);
    setModelQuery('');
    setOpenModel(false);
  };

  const renderApiKeyInput = (service: string, label: string) => (
    <div className="relative focus-within:[&>div>label]:pointer-events-none focus-within:[&>div>label]:top-0 focus-within:[&>div>label]:cursor-default focus-within:[&>div>label]:text-xs focus-within:[&>div>label]:font-medium focus-within:[&>div>label]:text-foreground">
      <div className="flex items-center justify-between">
        <label
          className="absolute top-1/2 block -translate-y-1/2 cursor-text px-1 text-sm text-muted-foreground/70 transition-[top,font-size,color] has-[+input:not(:placeholder-shown)]:pointer-events-none has-[+input:not(:placeholder-shown)]:top-0 has-[+input:not(:placeholder-shown)]:cursor-default has-[+input:not(:placeholder-shown)]:text-xs has-[+input:not(:placeholder-shown)]:font-medium has-[+input:not(:placeholder-shown)]:text-foreground"
          htmlFor={label}
        >
          <span className="inline-flex bg-background px-2">{label}</span>
        </label>
        <Button
          asChild
          size="icon"
          variant="ghost"
          className="absolute end-[28px] top-0 h-full"
        >
          <a
            aria-label={`Get ${label}`}
            className="flex items-center"
            href="https://vercel.com/docs/ai-gateway"
            rel="noopener noreferrer"
            target="_blank"
          >
            <ExternalLinkIcon className="size-4" />
            <span className="sr-only">Get {label}</span>
          </a>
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
      <DialogTrigger asChild>
        {trigger ?? (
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
        )}
      </DialogTrigger>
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
                  className="absolute start-1 top-0 z-10 block -translate-y-1/2 bg-background px-2 text-xs font-medium text-foreground"
                  htmlFor={modelTriggerId}
                >
                  Model
                </label>
                <Popover
                  open={openModel}
                  onOpenChange={(nextOpen) => {
                    setOpenModel(nextOpen);
                    if (!nextOpen) setModelQuery('');
                  }}
                >
                  <PopoverTrigger id={modelTriggerId} asChild>
                    <Button
                      size="lg"
                      variant="outline"
                      className="w-full justify-between"
                      aria-controls={modelOptionsId}
                      aria-expanded={openModel}
                      role="combobox"
                      type="button"
                    >
                      <code className="truncate">
                        {selectedModel?.label ?? tempModel}
                      </code>
                      <ChevronsUpDown className="ms-2 size-4 shrink-0 opacity-50" />
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent
                    className="w-(--radix-popover-trigger-width) p-0"
                    id={modelOptionsId}
                  >
                    <Command
                      filter={false}
                      query={modelQuery}
                      onQueryChange={setModelQuery}
                    >
                      <CommandInput
                        autoCapitalize="none"
                        autoComplete="off"
                        autoCorrect="off"
                        placeholder="Search or enter provider/model..."
                        spellCheck={false}
                        onKeyDown={(event) => {
                          if (event.key !== 'Escape') return;

                          event.preventDefault();
                          event.stopPropagation();
                          setModelQuery('');
                          setOpenModel(false);
                        }}
                      />
                      <CommandEmpty>
                        {normalizedQuery.length > MAX_MODEL_ID_LENGTH
                          ? `Model ID must be ${MAX_MODEL_ID_LENGTH} characters or fewer.`
                          : 'No model found. Enter a provider/model slug (lowercase letters, digits, ., _, -, :).'}
                      </CommandEmpty>
                      <CommandList>
                        {canUseCustomModel ? (
                          <CommandGroup heading="Custom model">
                            <CommandItem
                              key={`custom:${normalizedQuery}`}
                              label={normalizedQuery}
                              value={normalizedQuery}
                              onSelect={() => selectModel(normalizedQuery)}
                            >
                              <span className="truncate">
                                Use <code>{normalizedQuery}</code>
                              </span>
                            </CommandItem>
                          </CommandGroup>
                        ) : null}

                        {showActiveCustomModel ? (
                          <CommandGroup heading="Current model">
                            <CommandItem
                              key={`active:${tempModel}`}
                              label={tempModel}
                              value={tempModel}
                              onSelect={() => selectModel(tempModel)}
                            >
                              <code className="truncate">{tempModel}</code>
                              <Check className="ms-auto size-4 shrink-0" />
                            </CommandItem>
                          </CommandGroup>
                        ) : null}

                        {filteredPresets.length > 0 ? (
                          <CommandGroup heading="Recommended">
                            {filteredPresets.map((m) => (
                              <CommandItem
                                key={m.value}
                                label={m.label}
                                value={m.value}
                                onSelect={() => selectModel(m.value)}
                              >
                                <div className="flex min-w-0 flex-col">
                                  <span className="truncate">{m.label}</span>
                                  <code className="truncate text-xs text-muted-foreground">
                                    {m.value === DEFAULT_AI_MODEL_ID
                                      ? DEFAULT_GATEWAY_MODEL
                                      : m.value}
                                  </code>
                                </div>
                                {tempModel === m.value && (
                                  <Check className="ms-auto size-4 shrink-0" />
                                )}
                              </CommandItem>
                            ))}
                          </CommandGroup>
                        ) : null}

                        {filteredGatewayModels.length > 0 ? (
                          <CommandGroup heading="AI Gateway">
                            {filteredGatewayModels.map((m) => (
                              <CommandItem
                                key={m.value}
                                label={m.label}
                                value={m.value}
                                onSelect={() => selectModel(m.value)}
                              >
                                <div className="flex min-w-0 flex-col">
                                  <span className="truncate">{m.label}</span>
                                  <code className="truncate text-xs text-muted-foreground">
                                    {m.value}
                                  </code>
                                </div>
                                {tempModel === m.value && (
                                  <Check className="ms-auto size-4 shrink-0" />
                                )}
                              </CommandItem>
                            ))}
                          </CommandGroup>
                        ) : null}
                      </CommandList>
                    </Command>
                  </PopoverContent>
                </Popover>
              </div>
            </div>
          </div>

          <Button size="lg" className="w-full" type="submit">
            Save changes
          </Button>
        </form>

        <p className="text-sm text-muted-foreground">
          Not stored anywhere. Used only for current session requests.
        </p>
      </DialogContent>
    </Dialog>
  );
}
