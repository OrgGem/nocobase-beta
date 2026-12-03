export declare class RpcTarget {}

type Callable = (...args: never[]) => unknown;

export type RpcStub<T> = {
  [K in keyof T]: T[K] extends (...args: infer A) => infer R ? (...args: A) => Promise<Awaited<R>> : never;
};

export interface RpcSessionOptions {
  onSendError?: (error: Error) => Error | void;
}

export declare function newMessagePortRpcSession<T extends object = Record<string, Callable>>(
  port: MessagePort,
  localMain?: unknown,
  options?: RpcSessionOptions,
): RpcStub<T>;
