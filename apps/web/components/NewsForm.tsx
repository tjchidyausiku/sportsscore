'use client';

import { createTranslator, type Locale } from '@ss/i18n';
import { useActionState } from 'react';
import type { FormState } from '@/lib/forms';
import { FilledInputs, useFilled } from './filled';

interface Props {
  locale: Locale;
  action: (state: FormState, form: FormData) => Promise<FormState>;
  /** Absent for a new post, which can only be saved as a draft. */
  post?: { title: string; body: string; publishedAt: string | null };
  /** True right after a new post was saved. */
  created?: boolean;
}

export function NewsForm({ locale, action, post, created }: Props) {
  const t = createTranslator(locale);
  const [state, formAction, pending] = useActionState(action, created ? { saved: true } : {});
  const filled = useFilled(state, { title: post?.title ?? '', body: post?.body ?? '' });
  const invalid = (name: string) => state.invalidFields?.includes(name) ?? false;
  const attributes = (name: 'title' | 'body') => ({
    name,
    required: true,
    defaultValue: state.values?.[name] ?? filled[name],
    'aria-invalid': invalid(name) ? true : undefined,
    'aria-describedby': invalid(name) ? `${name}-error` : undefined,
  });
  const message = (name: 'title' | 'body') =>
    invalid(name) && (
      <p id={`${name}-error`} className="text-sm text-red-800">
        {t(`news.error.${name}`)}
      </p>
    );

  return (
    <form
      action={formAction}
      aria-label={t(post ? 'news.edit' : 'news.new')}
      className="flex flex-col gap-4"
      noValidate
    >
      {state.error && (
        <p role="alert" className="alert">
          {t(state.error)}
        </p>
      )}
      {state.saved && (
        <p role="status" className="text-sm text-emerald-800">
          {t('common.saved')}
        </p>
      )}
      {post && <FilledInputs values={filled} typed={state.values} />}
      <div className="flex flex-col gap-1">
        <label className="field">
          {t('news.postTitle')}
          <input className="input" maxLength={160} {...attributes('title')} />
        </label>
        {message('title')}
      </div>
      <div className="flex flex-col gap-1">
        <label className="field">
          {t('news.body')}
          <textarea className="input" rows={12} maxLength={20000} {...attributes('body')} />
        </label>
        {message('body')}
      </div>
      <div className="flex flex-wrap gap-3">
        {/* The first button: Enter in the title only saves. */}
        <button type="submit" className="btn" disabled={pending}>
          {t(!post ? 'news.saveDraft' : 'news.save')}
        </button>
        {post && (
          <button
            type="submit"
            name="intent"
            value={post.publishedAt ? 'unpublish' : 'publish'}
            className="btn-secondary"
            disabled={pending}
          >
            {t(post.publishedAt ? 'news.saveUnpublish' : 'news.savePublish')}
          </button>
        )}
      </div>
    </form>
  );
}
