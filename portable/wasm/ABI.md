# Portable WASM ABI v1

One module instance owns one PCTM model and two byte buffers. Serialize each transaction through the following steps.

1. Check `abi_version() == 1`.
2. For operation 2 call `snapshot_buffer(length)`. For other operations call `input_buffer(length)` and write exactly that many bytes to the returned linear memory offset. For zero bytes the offset may be ignored. An oversized length returns zero and clears the input.
3. Call `execute(operation)`. It consumes the input and replaces the output. Status zero means success. Status one means the output contains a UTF-8 error message.
4. Read `output_size()` bytes from `output_buffer()` and copy them into host-owned memory before another call that mutates guest state. Discard old guest memory views after any call that can grow memory.

Pointers, lengths, operation IDs and status codes are Wasm i32 values. Lengths are interpreted as unsigned and limited to 512 MiB for operation 2 input and operation 3 output. All other inputs and outputs are limited to 64 MiB. Linear memory is capped at 1,792 MiB. Hosts must support the declared maximum. Budget extra room for host copies and any previous model. The guest imports no host functions. Each input is owned by the guest during execution.

| Operation | Input                                          | Successful output                                      |
| --------- | ---------------------------------------------- | ------------------------------------------------------ |
| 1         | UTF-8 JSON with `profile`, `histories`         | Empty, new model fitted                                |
| 2         | Existing PCTM v1 snapshot                      | Empty, new model loaded                                |
| 3         | Empty                                          | PCTM v1 snapshot                                       |
| 4         | UTF-8 JSON with `history`, `excluded`, `limit` | Ordered JSON array of `id` and binary32 `score` values |

A rejected fit or load leaves the prior model intact. Successful fit and load replace that model. The API has the same ID, profile and result limit rules as the native engine. Runtime traps, such as an allocation failure, are outside the status protocol. Recreate the instance after a trap.

The byte transfer is tested against both runtimes. Existing PCTM proofs cover the Rust engine under their documented assumptions. They do not cover host memory, thread scheduling or runtime behavior.

The native adapter also accepts operations 6 (load a file) and 7 (save to a new file). The input is a trusted local UTF-8 path. Success returns zero bytes. Native model bytes are bounded by the host and v1 field widths. File operations use buffered Rust streams and preserve the existing model on failed loads. Wasm has no filesystem access.
