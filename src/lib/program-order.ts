/** Apply the author's order to the items the caller is already allowed to display. */
export function inProgramOrder<T>(items:readonly T[], order:readonly string[], key:(item:T)=>string):T[] {
  const positions = new Map(order.map((id,index)=>[id,index]));
  return items.toSorted((a,b)=>(positions.get(key(a)) ?? order.length)-(positions.get(key(b)) ?? order.length));
}
