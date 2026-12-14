import { mcpPrivacyFilter } from './mcp-privacy.ts';
import { FieldError } from './validation.ts';

export async function toolResult(run:(filter:(value:string)=>string)=>Promise<unknown>) {
  let filter:((value:string)=>string)|undefined;
  try {
    const sanitize=await mcpPrivacyFilter();
    filter=sanitize;
    const data=await run(sanitize);
    const text=JSON.stringify(data,(_key,value:unknown)=>typeof value==='string' ? sanitize(value) : value);
    return {content:[{type:'text' as const,text}]};
  } catch (error) {
    if (!(error instanceof FieldError)) console.error('mcp_operation_failed', error instanceof Error ? error.name : 'unknown');
    const message=error instanceof FieldError && filter ? filter(error.message) : 'Не удалось выполнить запрос. Попробуйте еще раз.';
    return { isError:true, content:[{ type:'text' as const, text:message }] };
  }
}
