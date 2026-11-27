import { FieldError } from './validation.ts';

export async function toolResult(run: () => Promise<unknown>) {
  try {
    const data = await run();
    return { content:[{ type:'text' as const, text:JSON.stringify(data) }] };
  } catch (error) {
    if (!(error instanceof FieldError)) console.error('mcp_operation_failed', error instanceof Error ? error.name : 'unknown');
    const message = error instanceof FieldError ? error.message : 'Не удалось выполнить запрос. Попробуйте еще раз.';
    return { isError:true, content:[{ type:'text' as const, text:message }] };
  }
}
