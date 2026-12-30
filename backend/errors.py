class ModelsNotReadyError(RuntimeError):
    pass


class UnsupportedLanguageError(RuntimeError):
    pass


class CloudConfigurationError(RuntimeError):
    pass


class CloudProcessingError(RuntimeError):
    pass
